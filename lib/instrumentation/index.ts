import { ClientRequest, ServerResponse } from 'node:http';
import { createRequire } from 'node:module';
import type { Context, Span, Tracer, TracerProvider } from '@opentelemetry/api';
import * as api from '@opentelemetry/api';
import { ProxyTracerProvider, SpanStatusCode } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import {
  CompositePropagator,
  W3CBaggagePropagator,
  W3CTraceContextPropagator,
} from '@opentelemetry/core';
import { OTLPTraceExporter as OTLPTraceExporterHttp } from '@opentelemetry/exporter-trace-otlp-http';
import { OTLPTraceExporter as OTLPTraceExporterProto } from '@opentelemetry/exporter-trace-otlp-proto';
import type { Instrumentation } from '@opentelemetry/instrumentation';
import { registerInstrumentations } from '@opentelemetry/instrumentation';
import { BunyanInstrumentation } from '@opentelemetry/instrumentation-bunyan';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { RedisInstrumentation } from '@opentelemetry/instrumentation-redis';
import {
  detectResources,
  resourceFromAttributes,
} from '@opentelemetry/resources';
import {
  BatchSpanProcessor,
  ConsoleSpanExporter,
  TracerProvider as SdkTracerProvider,
  SimpleSpanProcessor,
  type SpanExporter,
  type SpanProcessor,
} from '@opentelemetry/sdk-trace';
import {
  ATTR_SERVICE_NAME,
  ATTR_SERVICE_VERSION,
} from '@opentelemetry/semantic-conventions';
import { isPromise } from '@sindresorhus/is';
import { pkg } from '../expose.ts';
import { GetDatasourceReleasesSpanProcessor } from '../modules/datasource/span-processor.ts';
import { GitOperationSpanProcessor } from '../util/git/span-processor.ts';
import { isNotFound, isUnauthorized } from '../util/http/status.ts';
import { getResourceDetectors } from './detectors.ts';
import { FileSpanExporter } from './file-exporter.ts';
import type { RenovateSpanOptions } from './types.ts';
import {
  getFileExporterPath,
  getOtlpProtocol,
  isFileExporterEnabled,
  isTraceDebuggingEnabled,
  isTraceSendingEnabled,
  isTracingEnabled,
  massageThrowable,
} from './utils.ts';

let instrumentations: Instrumentation[] = [];

const grpcExporterPackage = '@opentelemetry/exporter-trace-otlp-grpc';

// The gRPC exporter is an optional package, as it pulls in `@grpc/grpc-js` and many more packages.
// It is loaded synchronously, as `init()` has to run before any instrumented module is imported.
function createGrpcExporter(): SpanExporter | undefined {
  try {
    const require = createRequire(import.meta.url);
    const { OTLPTraceExporter } = require(grpcExporterPackage) as {
      OTLPTraceExporter: new () => SpanExporter;
    };
    return new OTLPTraceExporter();
  } catch {
    // The logger can't be used here, as it must be imported after the instrumentation is initialized
    // oxlint-disable-next-line no-console -- intentional: logger is not available yet
    console.error(
      `OpenTelemetry: the gRPC protocol is configured, but \`${grpcExporterPackage}\` could not be loaded. Install it next to Renovate (e.g. \`npm install -g ${grpcExporterPackage}\`) or use \`http/protobuf\` or \`http/json\` as protocol. No OTLP exporter is registered.`,
    );
    return undefined;
  }
}

function createOtlpExporter(): SpanExporter | undefined {
  const protocol = getOtlpProtocol();
  if (protocol === 'grpc') {
    return createGrpcExporter();
  }
  if (protocol === 'http/protobuf') {
    return new OTLPTraceExporterProto();
  }
  return new OTLPTraceExporterHttp();
}

function registerProvider(provider: SdkTracerProvider): void {
  const contextManager = new AsyncLocalStorageContextManager();
  contextManager.enable();
  api.context.setGlobalContextManager(contextManager);
  api.propagation.setGlobalPropagator(
    new CompositePropagator({
      propagators: [
        new W3CTraceContextPropagator(),
        new W3CBaggagePropagator(),
      ],
    }),
  );
  api.trace.setGlobalTracerProvider(provider);
}

export function init(): void {
  const spanProcessors: SpanProcessor[] = [
    new GitOperationSpanProcessor(),
    new GetDatasourceReleasesSpanProcessor(),
  ];

  if (!isTracingEnabled()) {
    registerProvider(new SdkTracerProvider({ spanProcessors }));
    return;
  }

  // v8 ignore if -- TODO add tests
  if (process.env.OTEL_LOG_LEVEL) {
    api.diag.setLogger(
      new api.DiagConsoleLogger(),
      api.DiagLogLevel[
        process.env.OTEL_LOG_LEVEL.toUpperCase() as keyof typeof api.DiagLogLevel
      ],
    );
  }

  // add processors
  if (isTraceDebuggingEnabled()) {
    spanProcessors.push(
      new SimpleSpanProcessor({ exporter: new ConsoleSpanExporter() }),
    );
  }

  // OTEL specification environment variable
  if (isTraceSendingEnabled()) {
    const otlpExporter = createOtlpExporter();
    if (otlpExporter) {
      spanProcessors.push(new BatchSpanProcessor({ exporter: otlpExporter }));
    }
  }

  if (isFileExporterEnabled()) {
    spanProcessors.push(
      new BatchSpanProcessor({
        exporter: new FileSpanExporter(getFileExporterPath()),
      }),
    );
  }

  const env = process.env; // don't use getEnv() here to avoid circular dependency with env variables used in the resource detectors
  const baseResource = resourceFromAttributes({
    // https://github.com/open-telemetry/opentelemetry-specification/blob/main/specification/resource/semantic_conventions/README.md#semantic-attributes-with-sdk-provided-default-value
    [ATTR_SERVICE_NAME]: env.OTEL_SERVICE_NAME ?? 'renovate',
    // https://github.com/open-telemetry/opentelemetry-js/tree/main/semantic-conventions#unstable-semconv
    // https://github.com/open-telemetry/opentelemetry-js/blob/e9d3c71918635d490b6a9ac9f8259265b38394d0/semantic-conventions/src/experimental_attributes.ts#L7688
    ['service.namespace']: env.OTEL_SERVICE_NAMESPACE ?? 'renovatebot.com',
    [ATTR_SERVICE_VERSION]: env.OTEL_SERVICE_VERSION ?? pkg.version,
  });

  const detectedResource = detectResources({
    detectors: getResourceDetectors(env),
  });

  registerProvider(
    new SdkTracerProvider({
      resource: baseResource.merge(detectedResource),
      spanProcessors,
    }),
  );

  instrumentations = [
    new HttpInstrumentation({
      /* v8 ignore start -- not easily testable */
      applyCustomAttributesOnSpan: (span, request, response) => {
        // ignore 404 errors when the branch protection of Github could not be found. This is expected if no rules are configured
        if (
          request instanceof ClientRequest &&
          request.host === `api.github.com` &&
          request.path.endsWith(`/protection`) &&
          isNotFound(response)
        ) {
          span.setStatus({ code: SpanStatusCode.OK });
        } else if (
          request instanceof ClientRequest &&
          request.path === '/v2/' &&
          request.method === 'GET' &&
          !request.getHeader('authorization') &&
          response instanceof ServerResponse &&
          response.getHeader('www-authenticate') &&
          response.getHeader('docker-distribution-api-version') &&
          isUnauthorized(response)
        ) {
          // Docker API test expects 401 with `www-authenticate` header when registry requires authentication, so ignore this error
          span.setStatus({ code: SpanStatusCode.OK });
        }
      },
      /* v8 ignore stop -- not easily testable */
    }),
    new BunyanInstrumentation(),
    new RedisInstrumentation(),
  ];
  registerInstrumentations({
    instrumentations,
  });
}

// https://github.com/open-telemetry/opentelemetry-js-api/issues/34
/* v8 ignore next -- not easily testable */
export async function shutdown(): Promise<void> {
  const traceProvider = getTracerProvider();
  if (traceProvider instanceof SdkTracerProvider) {
    await traceProvider.shutdown();
  } else if (traceProvider instanceof ProxyTracerProvider) {
    const delegateProvider = traceProvider.getDelegate();
    if (delegateProvider instanceof SdkTracerProvider) {
      await delegateProvider.shutdown();
    }
  }
}

export function disableInstrumentations(): void {
  for (const instrumentation of instrumentations) {
    instrumentation.disable();
  }
}

export function getTracerProvider(): TracerProvider {
  return api.trace.getTracerProvider();
}

function getTracer(): Tracer {
  return getTracerProvider().getTracer('renovate');
}

export function instrument<F extends () => ReturnType<F>>(
  name: string,
  fn: F,
): ReturnType<F>;
export function instrument<F extends () => ReturnType<F>>(
  name: string,
  fn: F,
  options: RenovateSpanOptions,
): ReturnType<F>;
export function instrument<F extends () => ReturnType<F>>(
  name: string,
  fn: F,
  options: RenovateSpanOptions,
  context: Context,
): ReturnType<F>;
export function instrument<F extends () => ReturnType<F>>(
  name: string,
  fn: F,
  options: RenovateSpanOptions = {},
  context: Context = api.context.active(),
): ReturnType<F> {
  return getTracer().startActiveSpan(name, options, context, (span: Span) => {
    try {
      const ret = fn();
      if (isPromise(ret)) {
        return ret
          .catch((e) => {
            span.recordException(e);
            span.setStatus({
              code: SpanStatusCode.ERROR,
              message: massageThrowable(e),
            });
            throw e;
          })
          .finally(() => span.end()) as ReturnType<F>;
      }
      span.end();
      return ret;
    } catch (e) {
      span.recordException(e);
      span.setStatus({
        code: SpanStatusCode.ERROR,
        message: massageThrowable(e),
      });
      span.end();
      throw e;
    }
  });
}
