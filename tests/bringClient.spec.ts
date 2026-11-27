import { BringClient } from '../src/bringClient';

const mockLogin = jest.fn();
const mockGetItems = jest.fn();
const mockSaveItem = jest.fn();
const mockRemoveItem = jest.fn();
const mockLoadTranslations = jest.fn();
const mockLoadCatalog = jest.fn();
const mockSaveItemImage = jest.fn();
const mockRemoveItemImage = jest.fn();

jest.mock('bring-shopping', () => {
  const token = JSON.stringify({
    exp: Date.now() / 1000 + 20000,
  });
  const base64Url = Buffer.from(token).toString('base64');
  return jest.fn().mockImplementation(() => ({
    login: mockLogin,
    getItems: mockGetItems,
    saveItem: mockSaveItem,
    removeItem: mockRemoveItem,
    loadTranslations: mockLoadTranslations,
    loadCatalog: mockLoadCatalog,
    saveItemImage: mockSaveItemImage,
    removeItemImage: mockRemoveItemImage,
    bearerToken: `a.${base64Url}.a`,
  }));
});

const ITEM_UUID = '3f2b8c1e-9a4d-4e6b-8c2a-1d5e7f9a0b3c';

let sentBodies: string[] = [];

describe('BringClient functionality', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    process.env.BRING_EMAIL = 'test@example.com';
    process.env.BRING_PASSWORD = 'pw';
    // saveItem/removeItem/moveToRecentList now build their own escaped form
    // body instead of delegating to bring-shopping, so the suite has to stub
    // fetch. Without this these tests reach api.getbring.com for real and fail
    // with a 401.
    sentBodies = [];
    global.fetch = jest.fn().mockImplementation((_url: string, init: { body?: string }) => {
      sentBodies.push(String(init?.body ?? ''));
      return Promise.resolve({ ok: true, status: 204, text: () => Promise.resolve('') });
    }) as unknown as typeof fetch;
  });

  test('getItems adds itemId to purchase and recently items', async () => {
    const response = {
      purchase: [{ name: 'Milk', specification: '1L' }],
      recently: [{ name: 'Bread', specification: 'Whole' }],
    };
    mockGetItems.mockResolvedValue(response);
    const bc = new BringClient();

    const result = await bc.getItems('list1');

    expect(mockLogin).toHaveBeenCalledTimes(1);
    expect(mockGetItems).toHaveBeenCalledWith('list1');
    expect(result.purchase[0]).toEqual({ name: 'Milk', specification: '1L', itemId: 'Milk' });
    expect(result.recently[0]).toEqual({ name: 'Bread', specification: 'Whole', itemId: 'Bread' });
  });

  test('saveItem forwards empty specification string when undefined', async () => {
    const bc = new BringClient();

    await bc.saveItem('listA', 'Eggs', undefined);

    expect(mockLogin).toHaveBeenCalledTimes(1);
    const body = new URLSearchParams(sentBodies[0]);
    expect(body.get('purchase')).toBe('Eggs');
    expect(body.get('specification')).toBe('');
  });

  test('saveItemBatch saves each item individually', async () => {
    const bc = new BringClient();

    await bc.saveItemBatch('listB', [{ itemName: 'A', specification: '1' }, { itemName: 'B' }]);

    expect(sentBodies).toHaveLength(2);
    const first = new URLSearchParams(sentBodies[0]);
    const second = new URLSearchParams(sentBodies[1]);
    expect(first.get('purchase')).toBe('A');
    expect(first.get('specification')).toBe('1');
    expect(second.get('purchase')).toBe('B');
    expect(second.get('specification')).toBe('');
  });

  test('deleteMultipleItemsFromList removes each item', async () => {
    const bc = new BringClient();

    await bc.deleteMultipleItemsFromList('listC', ['x', 'y']);

    expect(sentBodies).toHaveLength(2);
    expect(new URLSearchParams(sentBodies[0]).get('remove')).toBe('x');
    expect(new URLSearchParams(sentBodies[1]).get('remove')).toBe('y');
  });

  test('loadTranslations defaults to en-US when no locale is provided', async () => {
    mockLoadTranslations.mockResolvedValue('ok');
    const bc = new BringClient();

    await bc.loadTranslations();

    expect(mockLoadTranslations).toHaveBeenCalledWith('en-US');
  });

  test('loadCatalog passes locale through', async () => {
    mockLoadCatalog.mockResolvedValue('catalog');
    const bc = new BringClient();

    await bc.loadCatalog('de-DE');

    expect(mockLoadCatalog).toHaveBeenCalledWith('de-DE');
  });

  test('saveItemImage sends base64 image data with the dependency signature', async () => {
    mockSaveItemImage.mockResolvedValue({ imageUrl: 'https://example.test/image.jpg' });
    const bc = new BringClient();

    await bc.saveItemImage(ITEM_UUID, 'aW1hZ2U=');

    expect(mockSaveItemImage).toHaveBeenCalledWith(ITEM_UUID, { imageData: 'aW1hZ2U=' });
  });

  test('removeItemImage sends only the item UUID', async () => {
    mockRemoveItemImage.mockResolvedValue('');
    const bc = new BringClient();

    await bc.removeItemImage(ITEM_UUID);

    expect(mockRemoveItemImage).toHaveBeenCalledWith(ITEM_UUID);
  });

  test('image calls refuse anything that is not a UUID before touching the API', async () => {
    const bc = new BringClient();

    await expect(bc.saveItemImage('../../bringusers/abc', 'aW1hZ2U=')).rejects.toThrow('Invalid item UUID');
    await expect(bc.removeItemImage(`${ITEM_UUID}?x=1`)).rejects.toThrow('Invalid item UUID');

    expect(mockLogin).not.toHaveBeenCalled();
    expect(mockSaveItemImage).not.toHaveBeenCalled();
    expect(mockRemoveItemImage).not.toHaveBeenCalled();
  });

  test('concurrent calls share a single login', async () => {
    mockGetItems.mockResolvedValue({ purchase: [], recently: [] });
    const bc = new BringClient();

    await Promise.all([bc.getItems('l1'), bc.getItems('l2'), bc.saveItem('l1', 'Eggs', null)]);

    expect(mockLogin).toHaveBeenCalledTimes(1);
  });

  test('a failed login can be retried', async () => {
    mockLogin.mockRejectedValueOnce(new Error('Cannot Login: bad password'));
    mockGetItems.mockResolvedValue({ purchase: [], recently: [] });
    const bc = new BringClient();

    await expect(bc.getItems('l1')).rejects.toThrow('bad password');
    await bc.getItems('l1');

    expect(mockLogin).toHaveBeenCalledTimes(2);
  });

  test('batch failures report which items were applied and which were not attempted', async () => {
    (global.fetch as jest.Mock)
      .mockResolvedValueOnce({ ok: true, status: 204, text: () => Promise.resolve('') })
      .mockResolvedValueOnce({ ok: false, status: 500, text: () => Promise.resolve('boom') });
    const bc = new BringClient();

    await expect(bc.saveItemBatch('listB', [{ itemName: 'A' }, { itemName: 'B' }, { itemName: 'C' }])).rejects.toThrow(
      'Failed on "B" (2 of 3): Bring! API PUT /v2/bringlists/listB failed (500): boom. ' +
        'Already applied: ["A"]. Not attempted: ["C"].',
    );
    expect(global.fetch).toHaveBeenCalledTimes(2);
  });

  test('deleteMultipleItemsFromList reports partial progress on failure', async () => {
    (global.fetch as jest.Mock).mockResolvedValueOnce({ ok: false, status: 401, text: () => Promise.resolve('') });
    const bc = new BringClient();

    await expect(bc.deleteMultipleItemsFromList('listC', ['x', 'y'])).rejects.toThrow(
      'Already applied: []. Not attempted: ["y"].',
    );
  });
});

describe('BringClient item translation', () => {
  const EN = { Milch: 'Milk', Nudeln: 'Pasta', Pasta: 'Noodles' };

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.BRING_EMAIL = 'test@example.com';
    process.env.BRING_PASSWORD = 'pw';
    delete process.env.BRING_LOCALE;
    sentBodies = [];
    global.fetch = jest.fn().mockImplementation((_url: string, init: { body?: string }) => {
      sentBodies.push(String(init?.body ?? ''));
      return Promise.resolve({ ok: true, status: 204, text: () => Promise.resolve('') });
    }) as unknown as typeof fetch;
    mockLoadTranslations.mockResolvedValue(EN);
  });

  afterEach(() => mockLoadTranslations.mockReset());

  test('getItems returns English names and keeps the stored key as itemId', async () => {
    mockGetItems.mockResolvedValue({
      purchase: [
        { name: 'Milch', specification: '1L' },
        { name: 'Oat milk', specification: '' },
      ],
      recently: [{ name: 'Pasta', specification: '' }],
    });

    const result = await new BringClient().getItems('list1');

    expect(mockLoadTranslations).toHaveBeenCalledWith('en-US');
    expect(result.purchase).toEqual([
      { name: 'Milk', specification: '1L', itemId: 'Milch' },
      { name: 'Oat milk', specification: '', itemId: 'Oat milk' },
    ]);
    expect(result.recently).toEqual([{ name: 'Noodles', specification: '', itemId: 'Pasta' }]);
  });

  test('writes map English names to catalog keys', async () => {
    const bc = new BringClient();

    await bc.saveItem('l', 'milk', '2 L');
    await bc.saveItem('l', 'Oat milk', null);
    await bc.removeItem('l', 'Pasta');
    await bc.moveToRecentList('l', 'Milk');
    await bc.deleteMultipleItemsFromList('l', ['Pasta']);

    const fields = sentBodies.map((b) => new URLSearchParams(b));
    expect(fields[0].get('purchase')).toBe('Milch');
    expect(fields[0].get('specification')).toBe('2 L');
    expect(fields[1].get('purchase')).toBe('Oat milk');
    expect(fields[2].get('remove')).toBe('Pasta'); // an exact itemId is never re-mapped
    expect(fields[3].get('recently')).toBe('Milch');
    expect(fields[4].get('remove')).toBe('Nudeln'); // a name the user sees as "Pasta"
  });

  test('BRING_LOCALE picks the language or turns translation off', async () => {
    // getItems reshapes the response in place, so hand out a fresh one per call.
    mockGetItems.mockImplementation(async () => ({ purchase: [{ name: 'Milch', specification: '' }], recently: [] }));

    process.env.BRING_LOCALE = 'fr-FR';
    await new BringClient().getItems('l');
    expect(mockLoadTranslations).toHaveBeenLastCalledWith('fr-FR');

    mockLoadTranslations.mockClear();
    process.env.BRING_LOCALE = 'none';
    const result = await new BringClient().getItems('l');
    expect(mockLoadTranslations).not.toHaveBeenCalled();
    expect(result.purchase[0].name).toBe('Milch');
  });
});
