// Filters of the list pages: the bar under the page header (content type on the left, tag or genre
// search on the right) and the sort and language pickers of the header. Port of ContentTypePicker,
// StreamSortPicker, TagSearchField, FilterBar and LanguagePicker of the macOS app (lurk-macos,
// Sources/Lurk/Views/Filters.swift and Components.swift). The tag search is a combobox with a
// listbox, written like the sidebar's search field.

import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowUpDown, CircleX, Globe, Hash } from 'lucide-react';
import {
  contentTypes,
  maxTagLength,
  streamLanguages,
  type ContentType,
  type StreamLanguage,
  type StreamSort,
} from '@shared/browse';
import { Icon, MenuButton, Segmented, SuggestionPanel } from './index';
import { SearchInput, blurGraceMs } from './SearchInput';
import './filters.css';

/** Typing settles for this long before suggestions are asked for. */
const suggestDelayMs = 250;

/** A click a key or a screen reader made: a mouse counts its clicks. */
const isWithoutMouse = (event: MouseEvent) => event.detail === 0;

/**
 * Under the page header: the content type on the left (a category's page has none), whatever the page
 * adds on the right.
 */
export function FilterBar({
  content,
  onContent,
  children,
}: {
  content?: ContentType;
  onContent?(content: ContentType): void;
  children?: ReactNode;
}) {
  const { t } = useTranslation('browse');
  return (
    <div className="filter-bar">
      {content !== undefined && onContent ? (
        <Segmented
          options={contentTypes}
          value={content}
          label={t('content.label')}
          help={t('content.help')}
          title={(option) => t(`content.${option}`)}
          onChange={onContent}
        />
      ) : null}
      {children ? <div className="filter-bar-trailing">{children}</div> : null}
    </div>
  );
}

export function SortPicker<T extends StreamSort>({
  options,
  value,
  onChange,
}: {
  options: readonly T[];
  value: T;
  onChange(sort: T): void;
}) {
  const { t } = useTranslation('browse');
  return (
    <MenuButton
      icon={ArrowUpDown}
      label={t('sort.label')}
      help={t('sort.help')}
      options={options}
      value={value}
      title={(option) => t(`sort.${option as StreamSort}`)}
      onChange={onChange}
    />
  );
}

export function LanguagePicker({
  value,
  onChange,
}: {
  value: StreamLanguage;
  onChange(language: StreamLanguage): void;
}) {
  const { t } = useTranslation('browse');
  return (
    <MenuButton
      icon={Globe}
      label={t('language.label')}
      help={t('language.help')}
      options={streamLanguages}
      value={value}
      title={languageName(t)}
      onChange={onChange}
    />
  );
}

export function languageName(t: (key: string) => string): (language: StreamLanguage) => string {
  return (language) => t(`language.${language || 'all'}`);
}

/** What the field and its capsule are called, by what is searched there (keys of browse.json). */
const searchTexts = {
  tag: {
    label: 'tag.label',
    placeholder: 'tag.placeholder',
    searching: 'tag.searching',
    suggestions: 'tag.suggestions',
    remove: 'tag.remove',
    removeNamed: 'tag.removeNamed',
  },
  genre: {
    label: 'categories.genreLabel',
    placeholder: 'categories.genrePlaceholder',
    searching: 'categories.genreSearching',
    suggestions: 'categories.genreSuggestions',
    remove: 'categories.genreRemove',
    removeNamed: 'categories.genreRemoveNamed',
  },
} as const;

/** A search field for one tag or genre with suggestions; the chosen one becomes a capsule with ×. */
export function TagSearchField({
  searches,
  tag,
  onTag,
  suggest,
  normalize = (input) => input,
}: {
  searches: keyof typeof searchTexts;
  tag: string | null;
  onTag(tag: string | null): void;
  suggest(query: string): Promise<string[]>;
  /**
   * Where only known tags can be chosen (the genres): the tag as it is called, or null for an unknown
   * one. The system's beep then refuses it, and the text stays to be corrected.
   */
  normalize?(input: string): string | null;
}) {
  const { t } = useTranslation('browse');
  const texts = searchTexts[searches];
  const [text, setText] = useState('');
  const [suggestions, setSuggestions] = useState<{ query: string; items: string[] }>({ query: '', items: [] });
  const [highlighted, setHighlighted] = useState(0);
  const [loading, setLoading] = useState(false);
  const [panelWanted, setPanelWanted] = useState(false);
  const blurTimer = useRef<number | undefined>(undefined);
  const input = useRef<HTMLInputElement>(null);
  const removeButton = useRef<HTMLButtonElement>(null);
  const focusFollows = useRef(false);
  const listId = useId();
  const suggestRef = useRef(suggest);
  suggestRef.current = suggest;

  const shown = suggestions.items.slice(0, 8);
  const open = panelWanted && text.trim() !== '' && shown.length > 0;

  useEffect(() => {
    const query = text.trim();
    if (query.length < 2) {
      setSuggestions({ query: '', items: [] });
      setLoading(false);
      return;
    }
    let current = true;
    const timer = window.setTimeout(() => {
      setLoading(true);
      suggestRef.current(query).then(
        (items) => {
          // Typed on meanwhile: the answer belongs to older text.
          if (!current) return;
          setSuggestions({ query, items });
          setHighlighted(0);
          setLoading(false);
        },
        () => current && setLoading(false),
      );
    }, suggestDelayMs);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [text]);

  // The field and the capsule take each other's place, and the one with the focus goes. Used without a
  // mouse, the other one gets it: the next key lands there, and a screen reader says what is there now.
  useLayoutEffect(() => {
    if (focusFollows.current) (tag === null ? input : removeButton).current?.focus();
    focusFollows.current = false;
  }, [tag]);

  function choose(value: string, withoutMouse: boolean) {
    const trimmed = value.trim();
    if (!trimmed) return;
    const known = normalize(trimmed);
    if (known === null) {
      window.lurk.beep();
      return;
    }
    window.clearTimeout(blurTimer.current);
    focusFollows.current = withoutMouse;
    onTag(known);
    setText('');
    setSuggestions({ query: '', items: [] });
    setPanelWanted(false);
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        setHighlighted((index) => Math.min(index + 1, Math.max(shown.length - 1, 0)));
        break;
      case 'ArrowUp':
        event.preventDefault();
        setHighlighted((index) => Math.max(index - 1, 0));
        break;
      case 'Enter': {
        event.preventDefault();
        // Only suggestions for what is typed now; otherwise the text as typed.
        const fresh = suggestions.query === text.trim() ? shown[highlighted] : undefined;
        choose(fresh ?? text, true);
        break;
      }
      case 'Escape':
        event.preventDefault();
        if (text) setText('');
        else input.current?.blur();
        break;
    }
  }

  if (tag !== null) {
    return (
      <span className="tag-capsule">
        <Icon icon={Hash} size={13} className="tag-capsule-icon" />
        <span className="tag-capsule-text">{tag}</span>
        <button
          ref={removeButton}
          type="button"
          className="search-input-clear"
          title={t(texts.remove)}
          aria-label={t(texts.removeNamed, { tag })}
          // The Return that chose the tag and is still held must not remove it again.
          onKeyDown={(event) => {
            if (event.key === 'Enter' && event.repeat) event.preventDefault();
          }}
          onClick={(event) => {
            focusFollows.current = isWithoutMouse(event);
            onTag(null);
          }}
        >
          <Icon icon={CircleX} size={14} />
        </button>
      </span>
    );
  }

  return (
    <div className="tag-search">
      <SearchInput
        ref={input}
        icon={Hash}
        value={text}
        onChange={(value) => {
          setText(value);
          setPanelWanted(true);
        }}
        placeholder={t(texts.placeholder)}
        clearLabel={t('tag.clear')}
        loading={loading}
        loadingLabel={t(texts.searching)}
        inputProps={{
          role: 'combobox',
          'aria-label': t(texts.label),
          'aria-expanded': open,
          'aria-controls': listId,
          'aria-autocomplete': 'list',
          'aria-activedescendant': open ? `${listId}-${highlighted}` : undefined,
          maxLength: maxTagLength,
          onKeyDown,
          onFocus: () => {
            window.clearTimeout(blurTimer.current);
            setPanelWanted(true);
          },
          onBlur: () => {
            blurTimer.current = window.setTimeout(() => setPanelWanted(false), blurGraceMs);
          },
        }}
      />
      <SuggestionPanel open={open} listId={listId} label={t(texts.suggestions)} className="tag-panel">
        {shown.map((suggestion, index) => (
          <li
            key={suggestion}
            id={`${listId}-${index}`}
            role="option"
            aria-selected={index === highlighted}
            className={`tag-option${index === highlighted ? ' is-highlighted' : ''}`}
            onMouseDown={(event) => event.preventDefault()}
            // As in the sidebar's search: a resting pointer does not move the mark to the row that
            // appears under it.
            onMouseMove={index === highlighted ? undefined : () => setHighlighted(index)}
            onClick={(event) => choose(suggestion, isWithoutMouse(event))}
          >
            <Icon icon={Hash} size={12} />
            <span className="tag-option-text">{suggestion}</span>
          </li>
        ))}
      </SuggestionPanel>
    </div>
  );
}
