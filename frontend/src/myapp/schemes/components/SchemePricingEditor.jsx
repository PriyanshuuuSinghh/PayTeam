import { useState } from "react";
import FormDialog from "../../../components/workspace/FormDialog";
import { emptySlab } from "../utils/pricingWorkspace.js";

function RuleDetails({ title, rule, change }) {
  if (!rule.type || rule.type === "disabled") return null;
  function edit(index, fields) {
    change({
      ...rule,
      slabs: rule.slabs.map((slab, slot) =>
        slot === index ? { ...slab, ...fields } : slab,
      ),
    });
  }
  return (
    <fieldset className="scheme-rule space-y-3">
      <legend className="px-1 font-semibold">{title}</legend>
      {rule.type === "slab" && (
        <>
          <p className="scheme-manager__muted text-xs">
            Ranges are consecutive. Each upper limit is inclusive, and the last
            range has no upper limit.
          </p>
          {rule.slabs.map((slab, index) => (
            <div className="scheme-slab" key={index}>
              <label className="scheme-field">
                Slab {index + 1} upper limit (₹)
                {index === rule.slabs.length - 1 ? (
                  <input value="No upper limit" disabled />
                ) : (
                  <input
                    inputMode="decimal"
                    value={slab.upTo ?? ""}
                    onChange={(event) =>
                      edit(index, { upTo: event.target.value })
                    }
                  />
                )}
              </label>
              <label className="scheme-field">
                Rate type
                <select
                  value={slab.type}
                  onChange={(event) =>
                    edit(index, { type: event.target.value, value: "" })
                  }
                >
                  <option value="flat">Flat</option>
                  <option value="percentage">Percentage</option>
                </select>
              </label>
              <label className="scheme-field">
                Value ({slab.type === "flat" ? "₹" : "%"})
                <input
                  inputMode="decimal"
                  value={slab.value}
                  onChange={(event) =>
                    edit(index, { value: event.target.value })
                  }
                />
              </label>
              <button
                type="button"
                className="scheme-button scheme-button--secondary"
                disabled={rule.slabs.length <= 2}
                onClick={() =>
                  change({
                    ...rule,
                    slabs: rule.slabs.filter((_, slot) => slot !== index),
                  })
                }
              >
                Remove slab {index + 1}
              </button>
            </div>
          ))}
          <button
            type="button"
            className="scheme-button scheme-button--secondary"
            disabled={rule.slabs.length >= 20}
            onClick={() =>
              change({
                ...rule,
                slabs: [
                  ...rule.slabs.slice(0, -1),
                  emptySlab(),
                  rule.slabs.at(-1),
                ],
              })
            }
          >
            Add slab
          </button>
        </>
      )}
    </fieldset>
  );
}

export default function SchemePricingEditor({
  operator,
  charge,
  onApply,
  onClose,
  onDirty,
}) {
  const [details, setDetails] = useState(charge);
  function edit(value) {
    onDirty();
    setDetails(value);
  }
  return (
    <FormDialog
      title={`Service charge ranges for ${operator.name}`}
      close={onClose}
      wide
    >
      <div className="scheme-manager__surface scheme-service-modal">
        <h2 className="text-lg font-semibold">
          Service charge ranges for {operator.name}
        </h2>
        <RuleDetails title="Service charge" rule={details} change={edit} />
        <div className="scheme-form__actions">
          <button
            type="button"
            className="scheme-button scheme-button--secondary"
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            type="button"
            className="scheme-button scheme-button--primary"
            onClick={() => onApply(details)}
          >
            Apply settings
          </button>
        </div>
      </div>
    </FormDialog>
  );
}
