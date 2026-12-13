// SetFilter names the game accepts, in the game's Filter enum order (names only). The level DB (refdict.json) has seen
// only 33 of them, so the checker uses this list to accept the rest with a warning instead of refusing them.
export const GAME_FILTERS = ['Grayscale', 'Sepia', 'Invert', 'VHS', 'EightiesTV', 'FiftiesTV', 'Arcade', 'LED', 'Rain', 'Blizzard',
  'PixelSnow', 'Compression', 'Glitch', 'Pixelate', 'Waves', 'Static', 'Grain', 'MotionBlur', 'Fisheye', 'Aberration', 'Drawing',
  'Neon', 'Handheld', 'NightVision', 'Funk', 'Tunnel', 'Weird3D', 'Blur', 'BlurFocus', 'GaussianBlur', 'HexagonBlack', 'Posterize',
  'Sharpen', 'Contrast', 'EdgeBlackLine', 'OilPaint', 'SuperDot', 'WaterDrop', 'LightWater', 'Petals', 'PetalsInstant'];
