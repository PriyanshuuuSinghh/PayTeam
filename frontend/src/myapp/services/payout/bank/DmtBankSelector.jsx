import { useEffect, useId, useRef, useState } from "react";
import { Lock, Search } from "lucide-react";
import { searchBanks } from "../dmtApi";
import { dmtError } from "../utils/dmtErrors";

export default function DmtBankSelector({
  selected,
  onSelect,
  field,
  disabled,
  inputRef,
}) {
  const id = useId();
  const input = useRef(null);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(null);
  const [result, setResult] = useState(null);
  const [revision, setRevision] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState("");
  const moreRequest = useRef(0);
  const term = query.trim();
  const search = open && !disabled && term.length >= 2;
  useEffect(() => {
    if (!search) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      searchBanks(term, 0, controller.signal).then(
        (page) => {
          if (!controller.signal.aborted) setResult({ term, revision, page });
        },
        (error) => {
          if (!controller.signal.aborted) setResult({ term, revision, error });
        },
      );
    }, 200);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [search, term, revision]);

  const current =
    search && result?.term === term && result?.revision === revision
      ? result
      : null;
  const options = current?.page?.items ?? [];
  const expanded = options.length > 0;
  const index = options.findIndex((bank) => bank.id === active);
  const optionId = (bank) => `${id}-bank-${bank.id}`;

  function select(bank) {
    moreRequest.current++;
    setLoadingMore(false);
    setMoreError("");
    onSelect(bank);
    setQuery(bank.name);
    input.current?.focus();
    setOpen(false);
    setActive(null);
  }

  async function loadMore() {
    if (!current?.page || loadingMore) return;
    const request = ++moreRequest.current;
    const offset = current.page.offset + current.page.items.length;
    setLoadingMore(true);
    setMoreError("");
    try {
      const page = await searchBanks(term, offset);
      if (request !== moreRequest.current || query.trim() !== term) return;
      setResult((previous) =>
        previous?.term === term && previous?.revision === revision
          ? {
              ...previous,
              page: {
                ...page,
                offset: previous.page.offset,
                items: [...previous.page.items, ...page.items],
              },
            }
          : previous,
      );
    } catch (failure) {
      if (request === moreRequest.current) setMoreError(dmtError(failure));
    } finally {
      if (request === moreRequest.current) setLoadingMore(false);
    }
  }

  return (
    <div
      className="relative min-w-0 pt-pay-payout-bank-selector"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setOpen(false);
          setActive(null);
        }
      }}
    >
      <label htmlFor={id} className="block font-semibold">
        Bank name
      </label>
      <div className="pt-pay-payout-icon-field">
        <Search size={17} aria-hidden="true" />
        <input
          ref={(element) => {
            input.current = element;
            if (inputRef) inputRef.current = element;
          }}
          id={id}
          name="bankSearch"
          className={field}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={expanded}
          aria-controls={expanded ? `${id}-options` : undefined}
          aria-activedescendant={
            index >= 0 ? optionId(options[index]) : undefined
          }
          aria-describedby={`${id}-help`}
          type="search"
          autoComplete="off"
          placeholder="Search bank name or IFSC"
          value={query}
          maxLength={80}
          disabled={disabled}
          onChange={(event) => {
            moreRequest.current++;
            setLoadingMore(false);
            setMoreError("");
            setQuery(event.currentTarget.value);
            setOpen(true);
            setActive(null);
            if (selected) onSelect(null);
          }}
          onFocus={() => {
            if (!selected) setOpen(true);
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape" && open) {
              event.preventDefault();
              setOpen(false);
              setActive(null);
            }
            if (event.key === "Enter" && open) {
              event.preventDefault();
              if (index >= 0) select(options[index]);
            }
            if (["ArrowDown", "ArrowUp"].includes(event.key)) {
              event.preventDefault();
              if (!expanded) {
                setOpen(true);
                return;
              }
              const next =
                index < 0
                  ? event.key === "ArrowDown"
                    ? 0
                    : options.length - 1
                  : (index +
                      (event.key === "ArrowDown" ? 1 : -1) +
                      options.length) %
                    options.length;
              setActive(options[next].id);
              document
                .getElementById(optionId(options[next]))
                ?.scrollIntoView({ block: "nearest" });
            }
          }}
        />
      </div>
      <p id={`${id}-help`} className="pt-pay-payout-dialog-help">
        {selected
          ? "Selected from the PayTeam bank catalogue."
          : "Enter at least two characters and choose a suggestion."}
      </p>
      {search && !current && (
        <p role="status" className="text-sm">
          Searching banks…
        </p>
      )}
      {current?.error && (
        <div className="text-sm">
          <p role="alert">{dmtError(current.error)}</p>
          <button
            className="ptg-pill"
            type="button"
            onClick={() => {
              setRevision((value) => value + 1);
              input.current?.focus();
            }}
          >
            Retry search
          </button>
        </div>
      )}
      {current?.page && !expanded && (
        <p role="status" className="text-sm">
          No matching banks. Try another name or IFSC.
        </p>
      )}
      {expanded && (
        <>
          <ul
            id={`${id}-options`}
            role="listbox"
            aria-label="Matching banks"
            className="max-h-60 overflow-y-auto rounded-xl border border-current/15 bg-[var(--payteam-field)]"
          >
            {options.map((bank) => (
              <li
                key={bank.id}
                id={optionId(bank)}
                role="option"
                aria-selected={bank.id === active}
                className="cursor-pointer border-b border-current/10 px-3 py-2 last:border-b-0 hover:bg-[var(--payteam-selection)] aria-selected:bg-[var(--payteam-selection)]"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => select(bank)}
              >
                <span className="block font-medium">{bank.name}</span>
                <span className="text-sm text-[var(--payteam-muted)]">
                  {bank.ifsc} · Bank ID {bank.id}
                </span>
              </li>
            ))}
          </ul>
          {current.page.total > options.length && (
            <p className="text-sm">
              Type a more specific name or IFSC to narrow the matches.
            </p>
          )}
          {current.page.total > options.length && (
            <div className="flex items-center gap-3 p-2">
              <button
                type="button"
                className="ptg-pill"
                disabled={loadingMore}
                onClick={() => void loadMore()}
              >
                {loadingMore
                  ? "Loading banks…"
                  : moreError
                    ? "Retry loading more"
                    : "Load more banks"}
              </button>
              {moreError && (
                <p role="alert" className="text-sm">
                  {moreError}
                </p>
              )}
            </div>
          )}
        </>
      )}
      <label className="pt-pay-payout-dialog-field">
        <span>Global IFSC</span>
        <span className="pt-pay-payout-icon-field pt-pay-payout-readonly">
          <Lock size={16} aria-hidden="true" />
          <input
            className={field}
            value={selected?.ifsc ?? ""}
            placeholder="Automatically filled"
            readOnly
          />
        </span>
      </label>
    </div>
  );
}
