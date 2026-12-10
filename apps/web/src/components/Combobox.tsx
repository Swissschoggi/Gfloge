import { useEffect, useRef, useState, type ReactNode } from 'react'

export type ComboboxOption = { id: string }

type ComboboxProps<T extends ComboboxOption> = {
  id: string
  /** Accessible name for the input and the option list. */
  label: string
  value: T | null
  onChange: (value: T | null) => void
  options: T[]
  /** Text inserted into the input once an option is chosen. */
  getValueLabel: (option: T) => string
  /** Haystack used for local filtering. */
  getSearchText: (option: T) => string
  renderOption: (option: T) => ReactNode
  placeholder?: string
  clearLabel: string
  className?: string
  /** Shown under the input when the query has no matches. */
  emptyMessage?: ReactNode
  /** Suppresses the empty message while a remote lookup is in flight. */
  loading?: boolean
  /**
   * Controlled search text for remote lookups. When set, options are assumed to
   * be already filtered by the server and are rendered as received.
   */
  query?: string
  onQueryChange?: (query: string) => void
}

/**
 * One combobox for airports, airlines, countries and anything else with an
 * `id`. Keyboard behaviour (arrows, Enter, Escape, Home/End) and ARIA wiring
 * live here so every picker behaves the same.
 */
export function Combobox<T extends ComboboxOption>({
  id,
  label,
  value,
  onChange,
  options,
  getValueLabel,
  getSearchText,
  renderOption,
  placeholder,
  clearLabel,
  className,
  query,
  onQueryChange,
  emptyMessage,
  loading = false,
}: ComboboxProps<T>) {
  const controlled = query !== undefined
  const [internalQuery, setInternalQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [highlightedIndex, setHighlightedIndex] = useState(0)
  const listRef = useRef<HTMLUListElement>(null)
  const listboxId = `${id}-listbox`

  const search = controlled ? query : internalQuery
  const needle = search.trim().toLowerCase()
  const filtered = controlled
    ? options
    : options.filter((option) => getSearchText(option).toLowerCase().includes(needle)).slice(0, 20)

  useEffect(() => {
    setHighlightedIndex(0)
  }, [search])

  useEffect(() => {
    const item = listRef.current?.children[highlightedIndex] as HTMLElement | undefined
    item?.scrollIntoView({ block: 'nearest' })
  }, [highlightedIndex])

  function setQuery(next: string) {
    if (controlled) onQueryChange?.(next)
    else setInternalQuery(next)
  }

  function selectOption(option: T) {
    onChange(option)
    setQuery('')
    setHighlightedIndex(0)
    setOpen(false)
  }

  function handleChange(next: string) {
    setQuery(next)
    onChange(null)
    setOpen(true)
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Escape') {
      event.preventDefault()
      setQuery('')
      onChange(null)
      setOpen(false)
      return
    }
    if (filtered.length === 0) return
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault()
        setOpen(true)
        setHighlightedIndex((current) => Math.min(current + 1, filtered.length - 1))
        break
      case 'ArrowUp':
        event.preventDefault()
        setOpen(true)
        setHighlightedIndex((current) => Math.max(current - 1, 0))
        break
      case 'Home':
        event.preventDefault()
        setHighlightedIndex(0)
        break
      case 'End':
        event.preventDefault()
        setHighlightedIndex(filtered.length - 1)
        break
      case 'Enter':
        if (filtered[highlightedIndex]) {
          event.preventDefault()
          selectOption(filtered[highlightedIndex]!)
        }
        break
    }
  }

  const showList = open && !value && search.trim().length > 0 && filtered.length > 0
  const showEmpty = open && !value && search.trim().length > 0 && filtered.length === 0 && !loading
  const activeOptionId = highlightedIndex < filtered.length ? `${id}-option-${highlightedIndex}` : undefined

  return (
    <div className={className ?? 'combobox'}>
      <input
        id={id}
        className="input"
        role="combobox"
        aria-label={label}
        aria-expanded={showList}
        aria-controls={listboxId}
        aria-activedescendant={showList ? activeOptionId : undefined}
        aria-autocomplete="list"
        autoComplete="off"
        value={value ? getValueLabel(value) : search}
        onChange={(event) => handleChange(event.target.value)}
        onKeyDown={handleKeyDown}
        onFocus={(event) => {
          setOpen(true)
          if (value) event.currentTarget.select()
        }}
        onClick={(event) => {
          // Replacing a chosen value should start a fresh search, not append.
          if (value) event.currentTarget.select()
        }}
        onBlur={() => setOpen(false)}
        placeholder={placeholder}
      />
      {showList && (
        <ul ref={listRef} id={listboxId} className="combobox-list" role="listbox" aria-label={`${label} options`}>
          {filtered.map((option, index) => (
            // Keyboard selection is handled by the combobox input through
            // aria-activedescendant; option elements are never focused.
            // eslint-disable-next-line jsx-a11y/click-events-have-key-events
            <li
              key={option.id}
              id={`${id}-option-${index}`}
              role="option"
              aria-selected={index === highlightedIndex}
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => setHighlightedIndex(index)}
              onClick={() => selectOption(option)}
            >
              {renderOption(option)}
            </li>
          ))}
        </ul>
      )}
      {showEmpty && emptyMessage && (
        <p className="combobox-empty" role="status">{emptyMessage}</p>
      )}
      {value && (
        <button type="button" className="quietlink" onClick={() => { onChange(null); setQuery('') }}>
          {clearLabel}
        </button>
      )}
    </div>
  )
}
