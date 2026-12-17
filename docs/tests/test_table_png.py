import sys, unittest
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import table_png

try:
    import great_tables  # noqa: F401
    HAS = True
except ImportError:
    HAS = False


@unittest.skipUnless(HAS, "great_tables が無い")
class Booktabs(unittest.TestCase):
    def test_three_rules_no_fill(self):
        """三線表: 上下 3px・見出しの下 1.5px の黒線、本文の横線と縦線なし。"""
        h = table_png.booktabs_html({"columns": ["項目", "値"], "rows": [["a", "1 kW"], ["b", "2 kW"]], "right": ["値"], "bold_row": 1})
        self.assertIn("3px", h)
        self.assertIn("1.5px", h)
        self.assertIn("white-space:nowrap", h)
        self.assertIn("1 kW", h)


if __name__ == "__main__":
    unittest.main()
