# -*- mode: python ; coding: utf-8 -*-
"""PyInstaller spec to freeze OpenTerminal Python Engine into a self-contained macOS arm64 directory."""

from PyInstaller.utils.hooks import collect_all, collect_data_files, collect_submodules

datas = []
binaries = []
hiddenimports = [
    "uvicorn.logging",
    "uvicorn.loops",
    "uvicorn.loops.asyncio",
    "uvicorn.protocols",
    "uvicorn.protocols.http",
    "uvicorn.protocols.http.h11_impl",
    "uvicorn.protocols.websockets",
    "uvicorn.protocols.websockets.websockets_impl",
    "uvicorn.lifespan",
    "uvicorn.lifespan.on",
    "websockets",
    "websockets.legacy",
    "websockets.legacy.server",
    "h11",
    "anyio._backends._asyncio",
    "pydantic.deprecated.decorator",
    "sklearn.utils._typedefs",
    "sklearn.neighbors._partition_nodes",
    "scipy.special._cdflib",
    "scipy.stats",
    "lxml.etree",
    "lxml._elementpath",
    "bs4",
    "dotenv",
    "httpx",
    "requests",
    "dateparser",
]

hiddenimports += collect_submodules("app")

for pkg in ("certifi", "tzdata", "curl_cffi", "yfinance", "duckdb", "pyarrow", "vectorbt", "numba", "llvmlite"):
    try:
        p_datas, p_bins, p_hidden = collect_all(pkg)
        datas += p_datas
        binaries += p_bins
        hiddenimports += p_hidden
    except Exception:
        pass

for data_pkg in ("scipy", "pandas", "numpy", "dateparser"):
    try:
        datas += collect_data_files(data_pkg)
    except Exception:
        pass

a = Analysis(
    ["engine_launcher.py"],
    pathex=["."],
    binaries=binaries,
    datas=datas,
    hiddenimports=list(dict.fromkeys(hiddenimports)),
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[
        "tkinter",
        "_tkinter",
        "pytest",
        "IPython",
        "jupyter_core",
        "ipywidgets",
        "nbformat",
        "jedi",
        "prompt_toolkit",
        "matplotlib.tests",
        "numpy.tests",
        "scipy.tests",
        "pandas.tests",
    ],
    noarchive=False,
)

pyz = PYZ(a.pure, a.zipped_data)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="openterminal-engine",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=True,
)

coll = COLLECT(
    exe,
    a.binaries,
    a.zipfiles,
    a.datas,
    strip=False,
    upx=False,
    name="openterminal-engine",
)
