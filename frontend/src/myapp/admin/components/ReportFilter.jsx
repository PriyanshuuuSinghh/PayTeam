import { useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import { Popover } from "@base-ui/react/popover";

// Report filters use the same accessible popover primitive as Analytics' date
// picker. Options are normal buttons, operable using Tab, Enter and Space.
export function ReportFilter({ label, value, options, onChange, icon: Icon }) {
  const [open, setOpen] = useState(false);
  const selected = options.find(option => option.value === value);
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        className="pt-report-control pt-report-filter"
        aria-label={label + ": " + (selected?.label ?? label)}
      >
        <Icon size={15} aria-hidden="true"/>
        <span>{selected?.label ?? label}</span>
        <ChevronDown size={14} className="pt-report-chevron" aria-hidden="true"/>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner align="end" sideOffset={8} collisionPadding={12} className="pt-report-positioner">
          <Popover.Popup className="pt-report-popover pt-report-options">
            <Popover.Title className="pt-report-popover-title">{label}</Popover.Title>
            <div className="pt-report-option-list">
              {options.map(option => (
                <button
                  key={option.value}
                  type="button"
                  className="pt-report-option"
                  aria-pressed={option.value === value}
                  onClick={() => {
                    setOpen(false);
                    if (option.value !== value) onChange(option.value);
                  }}
                >
                  <span>{option.label}</span>
                  {option.value === value && <Check size={16} aria-hidden="true"/>}
                </button>
              ))}
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
