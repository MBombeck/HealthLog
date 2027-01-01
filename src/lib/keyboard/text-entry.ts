/**
 * Enter in a text field, for a field that sends or saves on it.
 *
 * Korean, Chinese and Japanese are typed through an input method, where Enter
 * accepts the word being composed. That press must not send the half-written
 * text. Chrome and Firefox mark it with `isComposing`; Safari ends the
 * composition first and marks the press only with the key code 229.
 */
interface KeyPress {
  key: string;
  keyCode: number;
  nativeEvent: { isComposing: boolean };
}

/** Whether the press belongs to the input method and not to the field. */
export function isComposingKey(event: Omit<KeyPress, "key">): boolean {
  return event.nativeEvent.isComposing || event.keyCode === 229;
}

/** Whether the press is Enter meant for the field. */
export function isEnterKey(event: KeyPress): boolean {
  return event.key === "Enter" && !isComposingKey(event);
}

/**
 * A key handler for the field of a dialog without a form: Enter does what the
 * dialog's confirming button does. `run` checks what that button checks.
 */
export function onEnterKey(
  run: () => void,
): (event: KeyPress & { preventDefault: () => void }) => void {
  return (event) => {
    if (!isEnterKey(event)) return;
    event.preventDefault();
    run();
  };
}
