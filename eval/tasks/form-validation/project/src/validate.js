const FIELDS = ['email', 'password', 'confirm', 'age'];

export function validate(values) {
  const errors = {};
  for (const field of FIELDS) {
    if (!values[field]) errors[field] = 'Fill in this field';
  }
  return errors;
}
