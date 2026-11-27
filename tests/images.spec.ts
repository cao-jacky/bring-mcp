import { itemImageDataParam, itemUuidParam } from '../src/schemaShared';
import { getTool, loadServer, mockRemoveItemImage, mockSaveItemImage, mockTools } from './helpers';

const ITEM_UUID = '3f2b8c1e-9a4d-4e6b-8c2a-1d5e7f9a0b3c';

describe('image tools', () => {
  let consoleErrorSpy: jest.SpyInstance;

  beforeEach(async () => {
    consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    jest.clearAllMocks();
    mockTools.clear();
    await loadServer();
  });

  afterEach(() => consoleErrorSpy.mockRestore());

  it('rejects local paths and image data larger than 5 MiB', () => {
    expect(itemImageDataParam.imageData.safeParse('/path/to/image.jpg').success).toBe(false);
    expect(itemImageDataParam.imageData.safeParse('aW1hZ2U=').success).toBe(true);
    expect(itemImageDataParam.imageData.safeParse('A'.repeat(6_990_512)).success).toBe(false);
  });

  it('only accepts a UUID as the image item id', () => {
    expect(itemUuidParam.itemId.safeParse(ITEM_UUID).success).toBe(true);
    for (const bad of ['Milk', '../../bringusers/abc', `${ITEM_UUID}/../x`, `${ITEM_UUID}?x=1`, '']) {
      expect(itemUuidParam.itemId.safeParse(bad).success).toBe(false);
    }
  });

  it('registers both mutations with complete metadata', () => {
    expect(getTool('saveItemImage')).toMatchObject({
      title: 'Save Shopping Item Image',
      schema: { itemId: expect.anything(), imageData: expect.anything() },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    });
    expect(getTool('removeItemImage')).toMatchObject({
      title: 'Remove Shopping Item Image',
      schema: { itemId: expect.anything() },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    });
  });

  it('returns a normalized result when saving an image', async () => {
    mockSaveItemImage.mockResolvedValue({ imageUrl: 'https://example.test/image.jpg' });

    const result = await getTool('saveItemImage')!.callback({
      itemId: ITEM_UUID,
      imageData: 'aW1hZ2U=',
    });

    expect(mockSaveItemImage).toHaveBeenCalledWith(ITEM_UUID, 'aW1hZ2U=');
    expect(result.structuredContent).toEqual({
      success: true,
      itemId: ITEM_UUID,
      imageUrl: 'https://example.test/image.jpg',
    });
  });

  it('returns a normalized result when removing an image', async () => {
    mockRemoveItemImage.mockResolvedValue('');

    const result = await getTool('removeItemImage')!.callback({ itemId: ITEM_UUID });

    expect(mockRemoveItemImage).toHaveBeenCalledWith(ITEM_UUID);
    expect(result.structuredContent).toEqual({ success: true, itemId: ITEM_UUID });
  });

  it('marks image API failures as MCP errors', async () => {
    mockSaveItemImage.mockRejectedValue(new Error('Could not save image'));

    const result = await getTool('saveItemImage')!.callback({
      itemId: ITEM_UUID,
      imageData: 'aW1hZ2U=',
    });

    expect(result).toEqual({
      content: [{ type: 'text', text: 'Failed to save item image: Could not save image' }],
      isError: true,
    });
  });
});
