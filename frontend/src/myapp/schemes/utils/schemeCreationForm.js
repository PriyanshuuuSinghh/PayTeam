export function validateSchemeCreation(name, description) {
  const fields = {
    name: name.trim().normalize("NFC"),
    description: description.trim() || null,
  };
  const errors = {};
  if (!fields.name) errors.name = "Enter a scheme name.";
  else if ([...fields.name].length > 150)
    errors.name = "Use up to 150 characters for the scheme name.";
  if (fields.description && [...fields.description].length > 500)
    errors.description = "Use up to 500 characters for the description.";
  return { fields, errors };
}

export function schemeCreationFailure(error) {
  const status = error.response?.status;
  if (!status || status === 408 || status >= 500) {
    return {
      retry: true,
      message:
        "Creation could not be confirmed. Retry to check the same request.",
    };
  }
  const response = error.response.data;
  const fields = {};
  if (Array.isArray(response?.errors)) {
    for (const { field, message } of response.errors) {
      if (
        (field === "name" || field === "description") &&
        typeof message === "string"
      )
        fields[field] = message;
    }
  }
  return {
    fields,
    message: Object.keys(fields).length
      ? ""
      : response?.message || "Could not create the scheme.",
  };
}
