// An OSC 7501 sequence that ends in ST, as a program writes it to its terminal.
export function buildStatusSequence(body: string): string {
  return `\u001B]7501;${body}\u001B\\`;
}
