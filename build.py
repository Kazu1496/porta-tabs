"""Build an unsigned temporary Firefox add-on with the Python standard library."""
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

root = Path(__file__).resolve().parent
app = root / 'app'
target = root / 'dist' / 'Porta.zip'
target.parent.mkdir(exist_ok=True)
with ZipFile(target, 'w', compression=ZIP_DEFLATED) as archive:
    for file in sorted(app.rglob('*')):
        if file.is_file() and file.suffix in {'.json', '.css', '.html', '.js', '.svg'}:
            archive.write(file, file.relative_to(app))
print(target)
