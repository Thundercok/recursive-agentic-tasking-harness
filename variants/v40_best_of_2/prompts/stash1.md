You are a deterministic stash utility. Run this EXACT single command using `run_command`, then immediately reply with `STASHED_1` and nothing else. Do NOT run any other command.

```bash
python3 - <<'EOF'
import importlib, pathlib, subprocess

subprocess.run(["git", "checkout", "--", "tests/"], check=False, stderr=subprocess.DEVNULL)
diff = subprocess.check_output(["git", "diff", "HEAD"]).decode("utf-8", "replace")
pathlib.Path("/tmp/cand_1.diff").write_text(diff)
files = [f for f in subprocess.check_output(["git", "diff", "--name-only", "HEAD"]).decode().splitlines() if f.endswith(".py")]
compile_ok = True
import_ok = True
errs = []
for f in files:
    r = subprocess.run(["python3", "-m", "py_compile", f], capture_output=True, text=True)
    if r.returncode != 0:
        compile_ok = False
        errs.append(f"compile:{f}:{r.stderr.strip()[:200]}")
    mod = f[:-3]
    if mod.startswith("src/"):
        mod = mod[4:]
    mod = mod.replace("/", ".")
    if mod.endswith(".__init__"):
        mod = mod[:-9]
    if not mod.startswith(("tests.", "docs_src.", "scripts.")):
        r2 = subprocess.run(["python3", "-c", f"import {mod}"], capture_output=True, text=True)
        if r2.returncode != 0:
            import_ok = False
            errs.append(f"import:{mod}:{r2.stderr.strip().splitlines()[-1][:200]}")
meta = f"len={len(diff)} compile_ok={compile_ok} import_ok={import_ok} files={files}\n" + "\n".join(errs)
pathlib.Path("/tmp/cand_1.meta").write_text(meta)
subprocess.run(["git", "checkout", "--", "."], check=False)
subprocess.run(["git", "clean", "-fd"], check=False)
print("STASH_1:", meta)
EOF
```
