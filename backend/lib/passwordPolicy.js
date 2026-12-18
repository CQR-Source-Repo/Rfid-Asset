/** Password must be at least 8 characters and include a letter and a number. */
function validatePasswordStrength(password) {
  const value = password == null ? '' : String(password);
  if (value.length < 8) {
    return 'Password must be at least 8 characters';
  }
  if (!/[A-Za-z]/.test(value) || !/[0-9]/.test(value)) {
    return 'Password must include letters and numbers';
  }
  return null;
}

module.exports = { validatePasswordStrength };
