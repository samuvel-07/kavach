import React, { useState, useEffect, useMemo, useRef } from 'react';
import { IconSearch, IconArrowRight } from './Icons';

export default function CommandPalette({ open, onClose, navItems, onNavigate, onRunQuery, onExport, onToggleSidebar, recentQueries = [] }) {
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIdx(0);
      setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open]);

  const commands = useMemo(() => {
    const list = [];
    navItems.forEach(item => {
      list.push({
        id: `nav-${item.id}`,
        group: 'Navigate',
        label: item.label,
        hint: item.section,
        run: () => onNavigate(item.id),
      });
    });
    list.push({
      id: 'act-export',
      group: 'Actions',
      label: 'Export Conversation Report',
      hint: 'PDF / HTML',
      run: () => onExport(),
    });
    list.push({
      id: 'act-sidebar',
      group: 'Actions',
      label: 'Toggle Sidebar Rail',
      hint: 'Layout',
      run: () => onToggleSidebar(),
    });
    const starters = [
      'How many robbery cases were registered in 2025?',
      'Which district has the most cases?',
      'Which accused persons appear in more than one case?',
      'Show chain snatching cases in Bengaluru City',
    ];
    starters.forEach((q, idx) => {
      list.push({
        id: `q-${idx}`,
        group: 'Ask AI Assistant',
        label: q,
        hint: 'Query',
        run: () => onRunQuery(q),
      });
    });
    recentQueries.slice(0, 4).forEach((q, idx) => {
      list.push({
        id: `rec-${idx}`,
        group: 'Recent Queries',
        label: q.question,
        hint: q.timestamp ? new Date(q.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'Recent',
        run: () => onRunQuery(q.question),
      });
    });

    const trimmed = query.trim().toLowerCase();
    if (!trimmed) return list;
    const filtered = list.filter(c =>
      c.label.toLowerCase().includes(trimmed) || c.group.toLowerCase().includes(trimmed)
    );
    if (query.trim().length >= 3) {
      filtered.push({
        id: 'ask-custom',
        group: 'Ask AI Assistant',
        label: `Ask: "${query.trim()}"`,
        hint: 'Enter',
        run: () => onRunQuery(query.trim()),
      });
    }
    return filtered;
  }, [navItems, onNavigate, onExport, onToggleSidebar, onRunQuery, recentQueries, query]);

  useEffect(() => { setActiveIdx(0); }, [query]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); onClose(); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); setActiveIdx(i => Math.min(commands.length - 1, i + 1)); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); setActiveIdx(i => Math.max(0, i - 1)); }
      else if (e.key === 'Enter' && commands[activeIdx]) {
        e.preventDefault();
        commands[activeIdx].run();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, commands, activeIdx, onClose]);

  if (!open) return null;

  return (
    <div className="cmd-backdrop" onClick={onClose} role="dialog" aria-modal="true" aria-label="Command palette">
      <div className="cmd-dialog" onClick={e => e.stopPropagation()}>
        <div className="cmd-input-row">
          <IconSearch size={16} className="cmd-icon" />
          <input
            ref={inputRef}
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="Jump to module, run action, or ask a FIR question…"
            aria-label="Command search"
          />
          <kbd className="cmd-kbd">ESC</kbd>
        </div>
        <div className="cmd-list">
          {commands.length === 0 ? (
            <div className="cmd-empty">No matching commands.</div>
          ) : (
            commands.map((cmd, idx) => (
              <button
                key={cmd.id}
                className={`cmd-item ${idx === activeIdx ? 'active' : ''}`}
                onMouseEnter={() => setActiveIdx(idx)}
                onClick={() => { cmd.run(); onClose(); }}
              >
                <span className="cmd-group">{cmd.group}</span>
                <span className="cmd-label">{cmd.label}</span>
                <span className="cmd-hint">{cmd.hint}</span>
                <IconArrowRight size={13} />
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
