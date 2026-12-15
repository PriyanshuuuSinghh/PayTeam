import { PageState, Pager } from "./SchemePageLayout";

export default function SchemeRecords({
  resource,
  empty,
  headings,
  renderCells,
  onChangePage,
}) {
  return (
    <PageState resource={resource} empty={empty}>
      {({ items, pagination }) => (
        <>
          <section className="scheme-manager__surface scheme-table-wrap">
            <table className="scheme-table">
              <thead>
                <tr>
                  {headings.map((heading) => (
                    <th key={heading}>{heading}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr key={item.id}>{renderCells(item)}</tr>
                ))}
              </tbody>
            </table>
          </section>
          <Pager pagination={pagination} onChange={onChangePage} />
        </>
      )}
    </PageState>
  );
}
