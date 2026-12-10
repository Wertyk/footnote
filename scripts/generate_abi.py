"""ABI контрактов для TypeScript из contracts/out. Запуск: forge build && python3 scripts/generate_abi.py"""
import json, pathlib, subprocess

ROOT = pathlib.Path(__file__).resolve().parent.parent
NAMES = ["FactRegistry", "ThesisGate", "PlayerRegistry", "Arena", "FootnoteVault", "PriceMirror"]
out = [
    "// Сгенерировано scripts/generate_abi.py, руками не править.",
    'export { BASE_MAINNET_FEEDS, BASE_SEPOLIA } from "./addresses.ts";',
]
for name in NAMES:
    path = ROOT / f"contracts/out/{name}.sol/{name}.json"
    if not path.exists():  # контракт ещё не написан, есть только интерфейс
        path = ROOT / f"contracts/out/I{name}.sol/I{name}.json"
    abi = json.loads(path.read_text())["abi"]
    out.append(f"export const {name[0].lower() + name[1:]}Abi = {json.dumps(abi)} as const;")
(ROOT / "packages/contracts-abi/src/index.ts").write_text("\n".join(out) + "\n")
subprocess.run(["pnpm", "exec", "biome", "check", "--write", "packages/contracts-abi"], cwd=ROOT, check=True, capture_output=True)
