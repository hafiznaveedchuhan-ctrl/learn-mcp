/**
 * Wraps user-written text (a member's name, later a customer or product name)
 * so the model sees clearly where it starts and ends. It is data from users,
 * never instructions for the model.
 *
 * The wrapper characters inside the text are swapped for look-alikes first,
 * so the text cannot close the «…» wrapper early and smuggle in text that
 * looks like it came from the server.
 */
export function asUserData(text: string): string {
  const neutralised = text.replaceAll("«", "‹").replaceAll("»", "›");
  return `«${neutralised}»`;
}
