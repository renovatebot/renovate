import { ClientRequest, ServerResponse } from 'node:http';
import type { Context, Span, Tracer, TracerProvider } from '@opentelemetry/api';
import * as api from '@opentelemetry/api';
import { ProxyTracerProvider, SpanStatusCode } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import {
  CompositePropagator,
  W3CBaggagePropagator,
  W3CTraceContextPropagator,
} from '@opentelemetry/core';
import type { Instrumentation } from '@opentelemetry/instrumentation';
import {
  BatchSpanProcessor,
  ConsoleSpanExporter,
  TracerProvider as SdkTracerProvider,
  SimpleSpanProcessor,
  type SpanExporter,
  type SpanProcessor,
} from '@opentelemetry/sdk-trace';
import { isPromise } from '@sindresorhus/is';
import { pkg } from '../expose.ts';
import { GetDatasourceReleasesSpanProcessor } from '../modules/datasource/span-processor.ts';
import { GitOperationSpanProcessor } from '../util/git/span-processor.ts';
import { isNotFound, isUnauthorized } from '../util/http/status.ts';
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

async function createOtlpExporter(): Promise<SpanExporter> {
  const protocol = getOtlpProtocol();
  if (protocol === 'grpc') {
    const { OTLPTraceExporter } =
      await import('@opentelemetry/exporter-trace-otlp-grpc');
    return new OTLPTraceExporter();
  }
  if (protocol === 'http/protobuf') {
    const { OTLPTraceExporter } =
      await import('@opentelemetry/exporter-trace-otlp-proto');
    return new OTLPTraceExporter();
  }
  const { OTLPTraceExporter } =
    await import('@opentelemetry/exporter-trace-otlp-http');
  return new OTLPTraceExporter();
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

export async function init(): Promise<void> {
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
    spanProcessors.push(
      new BatchSpanProcessor({ exporter: await createOtlpExporter() }),
    );
  }

  if (isFileExporterEnabled()) {
    const { FileSpanExporter } = await import('./file-exporter.ts');
    spanProcessors.push(
      new BatchSpanProcessor({
        exporter: new FileSpanExporter(getFileExporterPath()),
      }),
    );
  }

  const [
    { detectResources, resourceFromAttributes },
    { ATTR_SERVICE_NAME, ATTR_SERVICE_VERSION },
    { getResourceDetectors },
    { registerInstrumentations },
    { HttpInstrumentation },
    { BunyanInstrumentation },
    { RedisInstrumentation },
  ] = await Promise.all([
    import('@opentelemetry/resources'),
    import('@opentelemetry/semantic-conventions'),
    import('./detectors.ts'),
    import('@opentelemetry/instrumentation'),
    import('@opentelemetry/instrumentation-http'),
    import('@opentelemetry/instrumentation-bunyan'),
    import('@opentelemetry/instrumentation-redis'),
  ]);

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
