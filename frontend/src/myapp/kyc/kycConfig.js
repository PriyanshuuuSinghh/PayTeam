import {
  User, Smartphone, CreditCard, Building2, Camera, FileSignature, Send,
} from "lucide-react";

export const kycSteps = [
    { id: 1, name: "Basic Details", icon: User, desc: "Personal & Business" },
    { id: 2, name: "Aadhaar Auth", icon: Smartphone, desc: "UIDAI OTP verify" },
    { id: 3, name: "PAN Verification", icon: CreditCard, desc: "Income Tax ID" },
    { id: 4, name: "Bank Details", icon: Building2, desc: "Settlement account" },
    { id: 5, name: "Media Uploads", icon: Camera, desc: "Photos & Video" },
    { id: 6, name: "Agreements", icon: FileSignature, desc: "Terms & consent" },
    { id: 7, name: "Review & Submit", icon: Send, desc: "Final submission" },
  ];

export function initialKycForm(storedUser) {
  return {
    fullName: storedUser?.name || "",
    phone: storedUser?.mobile?.replace(/^\+91/, "") || "",
    email: storedUser?.email || "",
    panNumber: "",
    panHolderName: "",
    panDob: "",
    businessType: "Sole Proprietorship",
    shopAddress: storedUser?.address || "",
    address: storedUser?.address || "",

    accountNumber: "",
    confirmAccountNumber: "",
    ifscCode: "",
    bankName: "",

    selfieFile: null,
    videoFile: null,
    shopPhotoFile: null,

    agreedTerms: false,
    agreedDataProcessing: false,
    agreedCreditCheck: false,
  };
}
