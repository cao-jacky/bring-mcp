import { ItemTranslator, resolveItemLocale } from '../src/itemTranslator';

// A slice of https://web.getbring.com/locale/articles.en-US.json, including
// its one ambiguity: "Pasta" is both a key ("Noodles") and the English name
// of the key "Nudeln".
const EN = { Milch: 'Milk', Äpfel: 'Apples', Nudeln: 'Pasta', Pasta: 'Noodles', Butter: 'Butter' };

describe('resolveItemLocale', () => {
  it('defaults to English and can be turned off', () => {
    expect(resolveItemLocale(undefined)).toBe('en-US');
    expect(resolveItemLocale(' de-DE ')).toBe('de-DE');
    for (const off of ['', 'none', 'OFF', 'false']) expect(resolveItemLocale(off)).toBeNull();
  });
});

describe('ItemTranslator', () => {
  it('translates catalog keys and leaves custom items alone', async () => {
    const t = new ItemTranslator('en-US', async () => EN);
    expect(await t.toLocal('Milch')).toBe('Milk');
    expect(await t.toLocal('Äpfel')).toBe('Apples');
    expect(await t.toLocal('Grandma’s jam')).toBe('Grandma’s jam');
  });

  it('maps typed names to catalog keys, preferring the local name', async () => {
    const t = new ItemTranslator('en-US', async () => EN);
    expect(await t.keyFromName('milk')).toBe('Milch');
    expect(await t.keyFromName(' Apples ')).toBe('Äpfel');
    expect(await t.keyFromName('Pasta')).toBe('Nudeln');
    expect(await t.keyFromName('Noodles')).toBe('Pasta');
    expect(await t.keyFromName('milch')).toBe('Milch');
    expect(await t.keyFromName('Oat milk')).toBe('Oat milk');
  });

  it('never re-maps an exact key passed as itemId', async () => {
    const t = new ItemTranslator('en-US', async () => EN);
    expect(await t.keyFromId('Pasta')).toBe('Pasta');
    expect(await t.keyFromId('Milch')).toBe('Milch');
    expect(await t.keyFromId('Milk')).toBe('Milch');
    expect(await t.keyFromId('Oat milk')).toBe('Oat milk');
  });

  it('loads the table once', async () => {
    const load = jest.fn().mockResolvedValue(EN);
    const t = new ItemTranslator('en-GB', load);
    await Promise.all([t.toLocal('Milch'), t.keyFromName('Milk'), t.keyFromId('Milch')]);
    expect(load).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledWith('en-GB');
  });

  it('passes names through when translation is off or fails, and retries after a failure', async () => {
    const off = jest.fn();
    expect(await new ItemTranslator(null, off).toLocal('Milch')).toBe('Milch');
    expect(off).not.toHaveBeenCalled();

    const load = jest
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce('not a map')
      .mockResolvedValue(EN);
    const t = new ItemTranslator('en-US', load);
    expect(await t.toLocal('Milch')).toBe('Milch');
    expect(await t.keyFromName('Milk')).toBe('Milk');
    expect(await t.toLocal('Milch')).toBe('Milk');
    expect(load).toHaveBeenCalledTimes(3);
  });
});
