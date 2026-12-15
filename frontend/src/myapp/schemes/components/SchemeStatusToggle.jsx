import SkeuomorphicToggle from "../../admin/components/SkeuomorphicToggle";

export default function SchemeStatusToggle({
  published,
  catalogueStatus,
  name,
  onChange,
  pending,
  locked,
}) {
  const active = Number(published) === 1;
  const status = active ? "Active" : "Inactive";
  return (
    <div className="scheme-availability">
      <SkeuomorphicToggle
        checked={active}
        onChange={onChange}
        disabled={pending || locked || !onChange}
        label={`${name}: ${status}. ${active ? "Deactivate" : "Activate"} service`}
        title={
          pending
            ? `Updating ${name}…`
            : `${active ? "Deactivate" : "Activate"} ${name}`
        }
      />
      {pending && <small role="status">Updating…</small>}
      {active && catalogueStatus !== 1 && <small>Catalogue inactive</small>}
    </div>
  );
}
