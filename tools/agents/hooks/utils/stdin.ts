let input: Promise<string> | undefined;

/**
 * Reads the hook input from stdin, once per process.
 */
export function readStdin(): Promise<string> {
  input ??= new Promise((resolve) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk: string) => {
      data += chunk;
    });
    process.stdin.on('end', () => resolve(data));
  });
  return input;
}
