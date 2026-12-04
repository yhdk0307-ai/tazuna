"""言語ごとのアダプタ。言語を足すときはここにアダプタを 1 つ足し、ALL に並べる。

どの読み手も Python 標準だけで動く（追加の導入なし。どの PC でも同じ結果）。
"""
from .c_lite import CAdapter
from .js_lite import JsAdapter
from .python_ast import PythonAdapter
from .vba import VbaAdapter

ALL = (PythonAdapter(), CAdapter(), JsAdapter(), VbaAdapter())
