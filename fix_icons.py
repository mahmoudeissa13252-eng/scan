import re

ICONS = {
    '🔗': '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="3" y="6" width="9" height="12" rx="2"/><rect x="12" y="6" width="9" height="12" rx="2"/><path d="M12 6v12"/></svg>',
    '✂️': '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="4" y="4" width="16" height="16" rx="2"/><path d="M12 4v16" stroke-dasharray="3 3"/></svg>',
    '🗜️': '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M4 8h16M4 16h16"/><path d="M9 5l3 3 3-3M9 19l3-3 3 3"/></svg>',
    '🔒': '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="5" y="10" width="14" height="10" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg>',
    '📝': '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M7 3h7l4 4v14H7z"/><path d="M14 3v4h4"/><path d="M9.5 13h5M9.5 16.5h3.5"/></svg>',
    '✍️': '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M4 20l4-1 9-9-3-3-9 9z"/><path d="M14 7l3 3"/></svg>',
    '🗂️': '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M3 7h6l2 2h10v10H3z"/><path d="M3 7V5h6l2 2"/></svg>',
    '🖨️': '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M7 8V4h10v4"/><rect x="4" y="8" width="16" height="8" rx="2"/><path d="M7 14h10v6H7z"/></svg>',
}

for path in ['index.html', 'js/app-library.js']:
    s = open(path, encoding='utf-8').read()
    for emoji, svg in ICONS.items():
        s = s.replace('<span class="tool-ico">%s</span>' % emoji, '<span class="tool-ico">%s</span>' % svg)
    open(path, 'w', encoding='utf-8').write(s)

left = []
for path in ['index.html', 'js/app-library.js']:
    s = open(path, encoding='utf-8').read()
    for emoji in ICONS:
        if emoji in s:
            left.append((path, emoji))
print('remaining emoji:', left)
