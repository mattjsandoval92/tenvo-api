import re

with open('artifacts/tenvo-dashboard/src/App.tsx', 'r') as f:
    content = f.read()

# Replace hardcoded zinc colors with semantic colors for dark mode

replacements = {
    'bg-zinc-50/50': 'bg-background',
    'bg-zinc-50': 'bg-background',
    'text-zinc-900': 'text-foreground',
    'text-zinc-500': 'text-muted-foreground',
    'text-zinc-400': 'text-muted-foreground',
    'text-zinc-600': 'text-muted-foreground',
    'text-zinc-50': 'text-foreground',
    'bg-zinc-100': 'bg-muted',
    'bg-zinc-950': 'bg-card',
    'bg-zinc-900/50': 'bg-muted/50',
    'bg-zinc-900': 'bg-muted',
    'bg-zinc-800': 'bg-muted-foreground/20',
    'border-zinc-800': 'border-border',
    'text-zinc-300': 'text-foreground',
    
    # StatusBadge
    "bg-emerald-50 text-emerald-700 hover:bg-emerald-50 border-emerald-200": "bg-emerald-500/15 text-emerald-500 hover:bg-emerald-500/15 border-emerald-500/20",
    
    # Shadows
    'shadow-sm': 'shadow-none',
    'shadow-xl': 'shadow-2xl shadow-primary/5',
    'shadow-md shadow-primary/20': 'shadow-lg shadow-primary/20',
    
    # Table headers
    'bg-muted/50': 'bg-card',
}

for old, new in replacements.items():
    content = content.replace(old, new)

# specific tweaks
content = content.replace('className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-zinc-100 text-zinc-600"', 'className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"')
content = content.replace('bg-white', 'bg-card text-card-foreground') # "Try again" button
content = content.replace('border-red-200 bg-red-50 text-red-900', 'border-destructive/30 bg-destructive/10 text-destructive')
content = content.replace('bg-destructive/15', 'bg-destructive/20')
content = content.replace('border-emerald-200 bg-emerald-50 text-emerald-700', 'border-emerald-500/30 bg-emerald-500/10 text-emerald-500')

with open('artifacts/tenvo-dashboard/src/App.tsx', 'w') as f:
    f.write(content)
