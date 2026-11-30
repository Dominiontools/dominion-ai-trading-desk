import ast
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
ENGINE = ROOT / "engine"
CONFIG_SCRIPT = ROOT / "scripts" / "configure-android-local-api.py"


def _android_python_bundle_modules():
    tree = ast.parse(CONFIG_SCRIPT.read_text(encoding="utf-8"))
    for node in ast.walk(tree):
        if isinstance(node, ast.For) and isinstance(node.target, ast.Name) and node.target.id == "name":
            if isinstance(node.iter, ast.Tuple):
                return {item.value[:-3] if item.value.endswith(".py") else item.value for item in node.iter.elts if isinstance(item, ast.Constant) and isinstance(item.value, str)}
    raise AssertionError("Android Python module copy list was not found.")


def test_android_python_bundle_contains_all_local_import_dependencies():
    bundled = _android_python_bundle_modules()
    missing = set()
    for module_name in bundled:
        source = ENGINE / f"{module_name}.py"
        assert source.is_file(), f"Bundled Android Python module is missing: {source}"
        parsed = ast.parse(source.read_text(encoding="utf-8"), filename=str(source))
        for node in ast.walk(parsed):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    if alias.name.startswith("engine."):
                        dependency = alias.name.split(".")[1]
                        if (ENGINE / f"{dependency}.py").exists() and dependency not in bundled:
                            missing.add(dependency)
            elif isinstance(node, ast.ImportFrom):
                dependency = None
                if node.module and node.module.startswith("engine."):
                    dependency = node.module.split(".")[1]
                elif node.level == 1 and node.module:
                    dependency = node.module.split(".")[0]
                if dependency and (ENGINE / f"{dependency}.py").exists() and dependency not in bundled:
                    missing.add(dependency)
    assert not missing, "Android Python bundle omits imported modules: " + ", ".join(sorted(missing))


def test_phone_bridge_sender_is_in_android_python_bundle():
    assert "crypto_phone_bridge" in _android_python_bundle_modules()
    assert "crypto_fee_policy" in _android_python_bundle_modules()
