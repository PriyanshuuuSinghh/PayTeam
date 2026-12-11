export function validateBasicDetails(formData) {
  const errors = {};

  if (!formData.fullName || formData.fullName.trim().length < 2) {
    errors.fullName = "Full Legal Name is required (minimum 2 characters).";
  }

  const cleanPhone = String(formData.phone || "").replace(/\D/g, "");
  if (!cleanPhone || cleanPhone.length !== 10) {
    errors.phone = "Please enter a valid 10-digit mobile number.";
  }

  const emailTrimmed = String(formData.email || "").trim();
  if (!emailTrimmed || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailTrimmed)) {
    errors.email = "Please enter a valid email address.";
  }

  const shopAddr = (formData.shopAddress || formData.address || "").trim();
  if (!shopAddr || shopAddr.length < 3) {
    errors.shopAddress = "Operating Commercial Address is required.";
  }

  return errors;
}
