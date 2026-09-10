import re

with open('artifacts/tenvo-dashboard/src/App.tsx', 'r') as f:
    content = f.read()

# Soften borders on cards
content = content.replace('<Card className="shadow-none">', '<Card className="shadow-none border-border/50">')
# And other generic cards (like the login and tenant picker)
content = content.replace('<Card className="shadow-2xl shadow-primary/5">', '<Card className="shadow-2xl shadow-primary/5 border-border/50">')

with open('artifacts/tenvo-dashboard/src/App.tsx', 'w') as f:
    f.write(content)
