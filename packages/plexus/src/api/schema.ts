/**
 * Interface « Standard Schema » (https://standardschema.dev), implémentée par Zod, Valibot,
 * ArkType… : les canaux acceptent n'importe lequel de ces schémas sans en dépendre.
 */
export interface StandardSchema<Output = unknown> {
  readonly "~standard": {
    readonly version: 1;
    readonly vendor: string;
    validate(value: unknown): StandardResult<Output> | Promise<StandardResult<Output>>;
  };
}

type StandardResult<Output> =
  | { readonly value: Output; readonly issues?: undefined }
  | { readonly issues: ReadonlyArray<{ readonly message: string }> };

/** Corps de message refusé par le schéma de son canal. */
export class PlexusValidationError extends Error {
  constructor(readonly issues: ReadonlyArray<{ readonly message: string }>) {
    super(`Invalid message body: ${issues.map((issue) => issue.message).join("; ")}`);
    this.name = "PlexusValidationError";
  }
}

export async function validate<T>(schema: StandardSchema<T>, value: unknown): Promise<T> {
  const result = await schema["~standard"].validate(value);
  if (result.issues) throw new PlexusValidationError(result.issues);
  return result.value;
}
