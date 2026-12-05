import sys
from pathlib import Path
import unittest

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from crystal_layout import fit, pack, distance


class CrystalLayoutTest(unittest.TestCase):
    def test_fits_rectangles_and_circles_without_distortion(self):
        self.assertEqual(fit(Image.new('L', (100, 100), 255), {'mode': 'box', 'widthMm': 40, 'heightMm': 20}), (20, 20))
        self.assertEqual(fit(Image.new('L', (200, 100), 255), {'mode': 'box', 'widthMm': 40, 'heightMm': 20}), (40, 20))
        self.assertAlmostEqual(fit(Image.new('L', (100, 100), 255), {'mode': 'circle', 'mm': 45})[0], 45 / 2**.5)
        with self.assertRaises(ValueError):
            fit(Image.new('L', (20, 20), 255), {'mode': 'box', 'widthMm': 0, 'heightMm': 20})

    def test_full_sheet_opens_next_board_at_same_scale(self):
        pieces = [{'name': str(i), 'id': f'{i:03d}', 'group': '旋转桌面插',
                   'sku': 'HUC.XZZMC-JIT-00001', 'w': 95, 'h': 95} for i in range(13)]
        boards = pack(pieces)
        self.assertGreater(len(boards), 1)
        pages = [[piece for row in page for piece in row['pieces']] for page in boards]
        self.assertEqual([piece['id'] for page in pages for piece in page], [piece['id'] for piece in pieces])
        for page in pages:
            self.assertTrue(all((piece['w'], piece['h']) == (95, 95) for piece in page))
            rects = [(i['x'], i['y'], i['x'] + i['w'], i['y'] + i['h']) for i in page]
            for index, rect in enumerate(rects):
                self.assertTrue(all(distance(rect, other) >= 4 for other in rects[index + 1:]))

    def test_adjacent_product_groups_share_rows_without_reordering(self):
        titles = ['金属怀表', '迷你折叠镜（绿色）', '迷你折叠镜（绿色）', '弹弹乐']
        widths = [45, 100, 100, 60]
        pieces = [{'name': str(i), 'id': f'{i:03d}', 'group': title,
                   'sku': f'HUC.TEST-JIT-{i:05d}', 'w': w, 'h': w / 2}
                  for i, (title, w) in enumerate(zip(titles, widths, strict=True), 1)]
        rows, = pack(pieces)
        self.assertEqual([['001', '002', '003'], ['004']],
                         [[p['id'] for p in row['pieces']] for row in rows])
        self.assertEqual(['金属怀表    001', '迷你折叠镜（绿色）    002-003'],
                         [heading['label'] for heading in rows[0]['headers']])
        left, right = rows[0]['headers']
        self.assertGreaterEqual(right['x'], left['x'] + left['width'] + 4 - 1e-8)

    def test_rebalances_a_singleton_tail_without_increasing_height(self):
        pieces = [{'name': str(i), 'id': f'{i:03d}', 'group': '弹弹乐',
                   'sku': f'HUC.TTL-JIT-{i:05d}', 'w': 80, 'h': 60}
                  for i in range(1, 5)]
        rows, = pack(pieces)
        self.assertEqual([['001', '002'], ['003', '004']], [[p['id'] for p in row['pieces']] for row in rows])
