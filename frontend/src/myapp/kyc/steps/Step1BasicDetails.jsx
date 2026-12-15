import React from "react";
import { User, Mail, Smartphone, MapPin, AlertCircle } from "lucide-react";

const fieldClass =
  "w-full bg-slate-50 border border-slate-300 rounded-xl px-3.5 py-2.5 text-sm text-slate-700 focus:outline-none";

export function Step1BasicDetails({ formData, onChange, errors = {} }) {
  return (
    <div className="space-y-6">
      <div className="border-b border-slate-200 pb-3">
        <h3 className="text-base font-semibold text-slate-900">
          Personal & Business Information
        </h3>
        <p className="text-xs text-slate-500 mt-0.5">
          Confirm your registered identity details and enter your primary
          commercial information.
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        {[
          {
            key: "fullName",
            label: "Full Legal Name",
            Icon: User,
            value: formData.fullName,
            readOnly: true,
          },
          {
            key: "phone",
            label: "Registered Mobile Number",
            Icon: Smartphone,
            value: formData.phone,
            readOnly: true,
          },
          {
            key: "email",
            label: "Primary Email Address",
            Icon: Mail,
            value: formData.email,
            readOnly: true,
          },
          {
            key: "shopAddress",
            label: "Address",
            Icon: MapPin,
            value: formData.shopAddress,
            readOnly: false,
            required: true,
          },
        ].map(({ key, label, Icon, value, readOnly, required }) => (
          <div key={key}>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">
              {label} {required && <span className="text-rose-500">*</span>}
            </label>
            <div className="relative">
              <Icon className="absolute left-3.5 top-3 w-4 h-4 text-slate-400" />
              <input
                type="text"
                maxLength={key === "shopAddress" ? 255 : undefined}
                value={value || ""}
                readOnly={readOnly}
                aria-readonly={readOnly ? "true" : undefined}
                onChange={
                  readOnly ? undefined : (e) => onChange(key, e.target.value)
                }
                placeholder={
                  key === "shopAddress"
                    ? "Enter your complete address (House No., Street, Area, City, State, Pincode)"
                    : undefined
                }
                className={`${fieldClass} pl-10 ${readOnly ? "" : "bg-white text-slate-900 placeholder:text-slate-400"} ${errors[key] ? "border-rose-400" : ""}`}
              />
            </div>
            {errors[key] && (
              <p className="text-xs text-rose-500 mt-1 flex items-center gap-1">
                <AlertCircle className="w-3.5 h-3.5" />
                {errors[key]}
              </p>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

export default Step1BasicDetails;
