// Form-field props per action field (name only; inputs carry their
// own labels/autocomplete in the screens).
export function actionFields<T>(): any {
  return new Proxy({}, {
    get: () => new Proxy({}, { get: (_t, field: string) => ({ name: field }) }),
  });
}
