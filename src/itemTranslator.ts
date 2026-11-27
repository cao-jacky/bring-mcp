/**
 * Bring! stores catalog items under German keys ("Milch", "Äpfel") whatever
 * language the user's app shows; the apps translate them for display using
 * https://web.getbring.com/locale/articles.<locale>.json, a flat
 * `{ germanKey: localName }` map. Custom items the user typed are stored as
 * typed and have no entry.
 *
 * This class does the same translation for MCP clients: catalog keys become
 * local names on the way out, and local names become catalog keys on the way
 * in, so saying "Milk" adds the real catalog item "Milch" (with its icon and
 * section) rather than a custom text item.
 */

export const DEFAULT_ITEM_LOCALE = 'en-US';
const DISABLED_VALUES = new Set(['', 'none', 'off', 'false']);

type Maps = {
  /** germanKey -> local name */
  toLocal: Map<string, string>;
  /** lower-cased local name -> germanKey */
  fromLocal: Map<string, string>;
  /** lower-cased germanKey -> germanKey */
  keys: Map<string, string>;
};

/** `BRING_LOCALE` unset means English; `none`/`off` turns translation off. */
export function resolveItemLocale(value: string | undefined): string | null {
  if (value === undefined) return DEFAULT_ITEM_LOCALE;
  return DISABLED_VALUES.has(value.trim().toLowerCase()) ? null : value.trim();
}

function buildMaps(raw: unknown): Maps | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const maps: Maps = { toLocal: new Map(), fromLocal: new Map(), keys: new Map() };
  for (const [key, local] of Object.entries(raw)) {
    if (typeof local !== 'string' || !local) continue;
    maps.toLocal.set(key, local);
    maps.keys.set(key.toLowerCase(), key);
    // First entry wins if two keys ever share a local name.
    if (!maps.fromLocal.has(local.toLowerCase())) maps.fromLocal.set(local.toLowerCase(), key);
  }
  return maps.toLocal.size > 0 ? maps : null;
}

export class ItemTranslator {
  private maps: Promise<Maps | null> | undefined;

  constructor(
    readonly locale: string | null,
    private readonly loadTranslations: (locale: string) => Promise<unknown>,
  ) {}

  /** Loads the translation table once. A failure is not cached: names pass through untranslated and the next call retries. */
  private load(): Promise<Maps | null> {
    if (!this.locale) return Promise.resolve(null);
    const locale = this.locale;
    // Promise.resolve().then also turns a synchronous throw into a fallback.
    this.maps ??= Promise.resolve()
      .then(() => this.loadTranslations(locale))
      .then(buildMaps, () => null);
    return this.maps.then((maps) => {
      if (!maps) this.maps = undefined;
      return maps;
    });
  }

  /** Catalog key -> local name. Custom items come back unchanged. */
  async toLocal(key: string): Promise<string> {
    const maps = await this.load();
    return maps?.toLocal.get(key) ?? key;
  }

  /**
   * For names a person or model typed ("milk"): match a local name first, then
   * a catalog key, else keep it as a custom item. Local name wins because
   * "Pasta" in English means the key "Nudeln", even though "Pasta" is also a
   * key of its own (shown in English as "Noodles").
   */
  async keyFromName(name: string): Promise<string> {
    const maps = await this.load();
    if (!maps) return name;
    const lower = name.trim().toLowerCase();
    return maps.fromLocal.get(lower) ?? maps.keys.get(lower) ?? name;
  }

  /**
   * For `itemId` values, which getItems returns as catalog keys: an exact key
   * match wins, so an id is never re-mapped to a different item. A local name
   * passed by mistake is still accepted.
   */
  async keyFromId(itemId: string): Promise<string> {
    const maps = await this.load();
    if (!maps || maps.toLocal.has(itemId)) return itemId;
    return maps.fromLocal.get(itemId.trim().toLowerCase()) ?? itemId;
  }
}
