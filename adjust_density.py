import re

with open('artifacts/tenvo-dashboard/src/App.tsx', 'r') as f:
    content = f.read()

# Increase density
replacements = {
    'p-6 md:p-10': 'p-5 md:p-8',
    'p-6 md:p-8': 'p-4 md:p-6',
    'p-6': 'p-5',
    'py-4': 'py-3',
    'gap-6': 'gap-5',
    'h-16': 'h-14',
    'min-h-screen p-6': 'min-h-screen p-4',
    'mt-8 border-t pt-6': 'mt-6 border-t pt-5',
}

for old, new in replacements.items():
    content = content.replace(old, new)

with open('artifacts/tenvo-dashboard/src/App.tsx', 'w') as f:
    f.write(content)
