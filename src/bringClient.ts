import Bring from 'bring-shopping';
import { ItemTranslator, resolveItemLocale } from './itemTranslator.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FALLBACK_TOKEN_LIFETIME_MS = 60 * 60 * 1000;

/** bring-shopping puts this value into a URL path unescaped, so only a UUID is safe. */
function assertUuid(value: string, label: string): void {
  if (!UUID_PATTERN.test(value)) {
    throw new Error(`Invalid ${label}: expected a UUID.`);
  }
}

/** Reads the `exp` claim of a JWT. Returns undefined if the token is not a decodable JWT. */
function readTokenExpiry(token: unknown): Date | undefined {
  if (typeof token !== 'string') return undefined;
  const payload = token.split('.')[1];
  if (!payload) return undefined;
  try {
    const { exp } = JSON.parse(Buffer.from(payload, 'base64url').toString()) as { exp?: unknown };
    return typeof exp === 'number' ? new Date(exp * 1000) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Runs `fn` for each item in order. Bring! has no transactional batch endpoint,
 * so if one step fails the earlier ones have already been applied. The error
 * says exactly which items went through and which were never attempted, so the
 * caller (usually a model) can report or retry accurately.
 */
async function runEach<T>(items: T[], describe: (item: T) => string, fn: (item: T) => Promise<string>) {
  const results: string[] = [];
  for (const [index, item] of items.entries()) {
    try {
      results.push(await fn(item));
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      const applied = items.slice(0, index).map(describe);
      const notAttempted = items.slice(index + 1).map(describe);
      throw new Error(
        `Failed on ${JSON.stringify(describe(item))} (${index + 1} of ${items.length}): ${reason}. ` +
          `Already applied: ${JSON.stringify(applied)}. Not attempted: ${JSON.stringify(notAttempted)}.`,
      );
    }
  }
  return results;
}

export class BringClient {
  private bring: Bring;
  private isLoggedIn = false;
  private tokenExpiresAt: Date | undefined;
  private loginInFlight: Promise<void> | undefined;
  private readonly translator: ItemTranslator;

  constructor(
    email = process.env.BRING_EMAIL ?? process.env.MAIL,
    password = process.env.BRING_PASSWORD ?? process.env.PW,
    locale: string | null = resolveItemLocale(process.env.BRING_LOCALE),
  ) {
    if (!email || !password) {
      throw new Error('Missing BRING_EMAIL or BRING_PASSWORD environment variables.');
    }
    this.bring = new Bring({ mail: email, password });
    // The translation files are public and need no login.
    this.translator = new ItemTranslator(locale, (target) => this.bring.loadTranslations(target));
  }

  private async _login() {
    try {
      await this.bring.login();
      this.isLoggedIn = true;
      // Renew well before the real expiry. If the token is not a decodable JWT,
      // assume a short lifetime instead of failing a login that succeeded.
      const expiry = readTokenExpiry(this.bring['bearerToken']);
      this.tokenExpiresAt = expiry
        ? new Date(expiry.getTime() - 10_000 * 1000)
        : new Date(Date.now() + FALLBACK_TOKEN_LIFETIME_MS);
    } catch (error) {
      this.isLoggedIn = false; // Ensure isLoggedIn is false if login fails
      throw error;
    }
  }

  private async ensureLoggedIn() {
    if (this.isLoggedIn && this.tokenExpiresAt && Date.now() <= this.tokenExpiresAt.getTime()) {
      return;
    }
    // Share one login between concurrent tool calls instead of starting several.
    this.loginInFlight ??= this._login().finally(() => {
      this.loginInFlight = undefined;
    });
    await this.loginInFlight;
  }

  async loadLists() {
    await this.ensureLoggedIn();
    return this.bring.loadLists();
  }
  async getItems(listUuid: string) {
    await this.ensureLoggedIn();
    const listDetails = await this.bring.getItems(listUuid);

    // Define an interface for the item structure
    interface BringItem {
      name: string;
      specification: string;
      itemId?: string;
      // Add other potential properties if known
    }

    // itemId keeps Bring!'s stored key (German for catalog items), which is what
    // the mutation endpoints need; name is translated for display.
    const addItemIdToItems = async (items: BringItem[]): Promise<BringItem[]> => {
      if (!Array.isArray(items)) return items;
      return Promise.all(
        items.map(async (item) => ({
          ...item,
          name: await this.translator.toLocal(item.name),
          itemId: item.name,
        })),
      );
    };

    if (listDetails && typeof listDetails === 'object') {
      // The bring.getItems() response type might not exactly match BringItem initially (e.g. missing itemId)
      // So, we cast to unknown first, then to BringItem[] for the transformation.
      if (listDetails.purchase) {
        listDetails.purchase = (await addItemIdToItems(
          listDetails.purchase as unknown as BringItem[],
        )) as unknown as typeof listDetails.purchase;
      }
      if (listDetails.recently) {
        listDetails.recently = (await addItemIdToItems(
          listDetails.recently as unknown as BringItem[],
        )) as unknown as typeof listDetails.recently;
      }
    }

    return listDetails;
  }
  async getItemsDetails(listUuid: string) {
    await this.ensureLoggedIn();
    return this.bring.getItemsDetails(listUuid);
  }
  /**
   * The legacy list-mutation endpoint, sent with correct form encoding.
   *
   * `bring-shopping` builds this body by string concatenation with no escaping
   * (`&purchase=${itemName}&recently=&specification=${specification}&...`), so
   * any `&`, `+` or `%` in a name corrupts the request - silently, because it
   * also never checks the response status:
   *
   *   "Fish & Chips"  -> stored as "Fish"          (truncated at the &)
   *   "Salt + Pepper" -> stored as "Salt   Pepper" (+ decoded as a space)
   *   "50% Cream"     -> never arrives at all      (invalid escape sequence)
   *
   * Going through URLSearchParams fixes both problems at once: values are
   * escaped, and a non-2xx now throws instead of being returned as an ordinary
   * string. Returns the raw body (empty on the usual 204) so callers see
   * exactly what the library used to give them.
   */
  private async legacyListMutation(listUuid: string, fields: Record<string, string>): Promise<string> {
    await this.ensureLoggedIn();
    const headers = this.bring['headers'] as Record<string, string>;
    const body = new URLSearchParams({
      purchase: '',
      recently: '',
      specification: '',
      remove: '',
      sender: 'null',
      ...fields,
    }).toString();

    const res = await fetch(`https://api.getbring.com/rest/v2/bringlists/${listUuid}`, {
      method: 'PUT',
      headers: {
        ...headers,
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      },
      body,
    });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`Bring! API PUT /v2/bringlists/${listUuid} failed (${res.status}): ${text.slice(0, 300)}`);
    }
    return text;
  }

  async saveItem(listUuid: string, itemName: string, specification: string | null | undefined) {
    const key = await this.translator.keyFromName(itemName);
    return this.legacyListMutation(listUuid, { purchase: key, specification: specification || '' });
  }
  async removeItem(listUuid: string, itemId: string) {
    return this.legacyListMutation(listUuid, { remove: await this.translator.keyFromId(itemId) });
  }
  async moveToRecentList(listUuid: string, itemId: string) {
    return this.legacyListMutation(listUuid, { recently: await this.translator.keyFromId(itemId) });
  }

  /**
   * Saves an image for an item on a shopping list.
   * @param itemUuid The UUID of the item.
   * @param imageData Base64-encoded image data.
   * @returns A promise that resolves when the image has been saved.
   */
  async saveItemImage(itemUuid: string, imageData: string): Promise<unknown> {
    assertUuid(itemUuid, 'item UUID');
    await this.ensureLoggedIn();
    return this.bring.saveItemImage(itemUuid, { imageData });
  }

  /**
   * Removes an image from an item on a shopping list.
   * @param itemUuid The UUID of the item.
   * @returns A promise that resolves when the image has been removed.
   */
  async removeItemImage(itemUuid: string): Promise<unknown> {
    assertUuid(itemUuid, 'item UUID');
    await this.ensureLoggedIn();
    return this.bring.removeItemImage(itemUuid);
  }

  async getAllUsersFromList(listUuid: string) {
    await this.ensureLoggedIn();
    return this.bring.getAllUsersFromList(listUuid);
  }
  async getUserSettings() {
    await this.ensureLoggedIn();
    return this.bring.getUserSettings();
  }
  async loadTranslations(locale?: string) {
    await this.ensureLoggedIn();
    return this.bring.loadTranslations(locale || 'en-US');
  }
  async loadCatalog(locale: string) {
    await this.ensureLoggedIn();
    return this.bring.loadCatalog(locale);
  }
  async getPendingInvitations() {
    await this.ensureLoggedIn();
    return this.bring.getPendingInvitations();
  }

  async saveItemBatch(listUuid: string, items: { itemName: string; specification?: string | null }[]) {
    await this.ensureLoggedIn();
    return runEach(
      items,
      (item) => item.itemName,
      (item) => this.saveItem(listUuid, item.itemName, item.specification || ''),
    );
  }

  async deleteMultipleItemsFromList(listUuid: string, itemNames: string[]) {
    await this.ensureLoggedIn();
    // These are names as the user sees them (e.g. English), so match by name first.
    return runEach(
      itemNames,
      (itemName) => itemName,
      async (itemName) => this.legacyListMutation(listUuid, { remove: await this.translator.keyFromName(itemName) }),
    );
  }
}

export type BringService = Pick<
  BringClient,
  | 'loadLists'
  | 'getItems'
  | 'getItemsDetails'
  | 'saveItem'
  | 'saveItemBatch'
  | 'removeItem'
  | 'moveToRecentList'
  | 'saveItemImage'
  | 'removeItemImage'
  | 'getAllUsersFromList'
  | 'getUserSettings'
  | 'loadTranslations'
  | 'loadCatalog'
  | 'getPendingInvitations'
  | 'deleteMultipleItemsFromList'
>;
