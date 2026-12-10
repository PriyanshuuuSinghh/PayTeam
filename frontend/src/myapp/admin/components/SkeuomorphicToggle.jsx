export default function SkeuomorphicToggle({
  checked,
  onChange,
  disabled = false,
  label,
  title,
}) {
  const stateLabel = checked ? "Active" : "Inactive";

  return (
    <button
      type="button"
      className="skeuomorphic-toggle"
      role="switch"
      aria-checked={checked}
      aria-label={label || `Scheme ${stateLabel.toLowerCase()}`}
      title={title || label || `Scheme ${stateLabel.toLowerCase()}`}
      disabled={disabled}
      onClick={onChange}
    >
      <span className="skeuomorphic-toggle__thumb" aria-hidden="true" />
    </button>
  );
}
