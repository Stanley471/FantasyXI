"use client";

import React, { useEffect, useState, useCallback, useRef } from "react";
import { createPortal } from "react-dom";
import { KeyboardIcon, ChevronRightIcon, SearchIcon, XIcon } from "@/components/ui/Icons";

interface Command {
  id: string;
  label: string;
  description: string;
  shortcut?: string;
  action: () => void;
  category: string;
}

const DEFAULT_COMMANDS: Command[] = [
  {
    id: "dashboard",
    label: "Go to Dashboard",
    description: "Navigate to the main dashboard",
    shortcut: "G D",
    action: () => window.location.href = "/",
    category: "Navigation",
  },
  {
    id: "team",
    label: "My Team",
    description: "View and manage your team",
    shortcut: "G T",
    action: () => window.location.href = "/team",
    category: "Navigation",
  },
  {
    id: "leagues",
    label: "Leagues",
    description: "Browse and join leagues",
    shortcut: "G L",
    action: () => window.location.href = "/leagues",
    category: "Navigation",
  },
  {
    id: "players",
    label: "Players",
    description: "Browse all players",
    shortcut: "G P",
    action: () => window.location.href = "/players",
    category: "Navigation",
  },
  {
    id: "fixtures",
    label: "Fixtures",
    description: "View upcoming fixtures",
    shortcut: "G F",
    action: () => window.location.href = "/fixtures",
    category: "Navigation",
  },
  {
    id: "leaderboard",
    label: "Leaderboard",
    description: "View overall leaderboard",
    shortcut: "G B",
    action: () => window.location.href = "/leaderboard",
    category: "Navigation",
  },
  {
    id: "stats",
    label: "Stats",
    description: "View statistics and analytics",
    shortcut: "G S",
    action: () => window.location.href = "/stats",
    category: "Navigation",
  },
  {
    id: "profile",
    label: "Profile",
    description: "View and edit your profile",
    shortcut: "G R",
    action: () => window.location.href = "/profile",
    category: "Navigation",
  },
  {
    id: "settings",
    label: "Settings",
    description: "Manage account settings",
    shortcut: "G E",
    action: () => window.location.href = "/settings",
    category: "Navigation",
  },
  {
    id: "search-players",
    label: "Search Players",
    description: "Open player search modal",
    shortcut: "/",
    action: () => document.dispatchEvent(new CustomEvent("open-player-search")),
    category: "Actions",
  },
  {
    id: "new-league",
    label: "Create League",
    description: "Create a new league",
    shortcut: "N L",
    action: () => window.location.href = "/leagues/create",
    category: "Actions",
  },
  {
    id: "transfer",
    label: "Make Transfer",
    description: "Open transfer modal",
    shortcut: "T",
    action: () => document.dispatchEvent(new CustomEvent("open-transfer-modal")),
    category: "Actions",
  },
  {
    id: "help",
    label: "Help & Shortcuts",
    description: "Show keyboard shortcuts help",
    shortcut: "?",
    action: () => document.dispatchEvent(new CustomEvent("open-help-modal")),
    category: "Actions",
  },
  {
    id: "theme-toggle",
    label: "Toggle Theme",
    description: "Switch between light and dark mode",
    shortcut: "Ctrl+Shift+T",
    action: () => document.dispatchEvent(new CustomEvent("toggle-theme")),
    category: "Settings",
  },
  {
    id: "notifications",
    label: "Notifications",
    description: "View notifications",
    shortcut: "N",
    action: () => document.dispatchEvent(new CustomEvent("open-notifications")),
    category: "Actions",
  },
];

export function CommandPaletteProvider({ 
  children, 
  isOpen: controlledIsOpen,
  onOpenChange 
}: { 
  children: React.ReactNode;
  isOpen?: boolean;
  onOpenChange?: (isOpen: boolean) => void;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [commands, setCommands] = useState<Command[]>(DEFAULT_COMMANDS);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);

  const effectiveIsOpen = controlledIsOpen ?? isOpen;
  const setEffectiveIsOpen = (value: boolean) => {
    if (controlledIsOpen !== undefined) {
      onOpenChange?.(value);
    } else {
      setIsOpen(value);
    }
  };

  // Filter commands based on search query
  const filteredCommands = commands.filter(
    (cmd) =>
      cmd.label.toLowerCase().includes(searchQuery.toLowerCase()) ||
      cmd.description.toLowerCase().includes(searchQuery.toLowerCase()) ||
      cmd.shortcut?.toLowerCase().includes(searchQuery.toLowerCase()) ||
      cmd.category.toLowerCase().includes(searchQuery.toLowerCase())
  );

  // Handle keyboard events
  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (!effectiveIsOpen) return;

      switch (e.key) {
        case "Escape":
          e.preventDefault();
          closePalette();
          break;
        case "ArrowDown":
          e.preventDefault();
          setSelectedIndex((prev) =>
            prev < filteredCommands.length - 1 ? prev + 1 : 0
          );
          break;
        case "ArrowUp":
          e.preventDefault();
          setSelectedIndex((prev) =>
            prev > 0 ? prev - 1 : filteredCommands.length - 1
          );
          break;
        case "Enter":
          e.preventDefault();
          if (filteredCommands[selectedIndex]) {
            filteredCommands[selectedIndex].action();
            closePalette();
          }
          break;
        case "Tab":
          e.preventDefault();
          // Cycle through commands
          setSelectedIndex((prev) =>
            prev < filteredCommands.length - 1 ? prev + 1 : 0
          );
          break;
        default:
          break;
      }
    },
    [effectiveIsOpen, filteredCommands, selectedIndex]
  );

  // Open palette with Cmd/Ctrl + K
  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        openPalette();
      }
      // Also open with Ctrl+Shift+P (VS Code style)
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key === "p") {
        e.preventDefault();
        openPalette();
      }
    };

    window.addEventListener("keydown", handleGlobalKeyDown);
    return () => window.removeEventListener("keydown", handleGlobalKeyDown);
  }, []);

  // Focus input when opened
  useEffect(() => {
    if (effectiveIsOpen && inputRef.current) {
      inputRef.current.focus();
      setSelectedIndex(0);
    }
  }, [effectiveIsOpen]);

  // Scroll selected item into view
  useEffect(() => {
    if (listRef.current && filteredCommands[selectedIndex]) {
      const item = listRef.current.children[selectedIndex] as HTMLElement;
      if (item) {
        item.scrollIntoView({ block: "nearest" });
      }
    }
  }, [selectedIndex, filteredCommands]);

  const openPalette = () => {
    setSearchQuery("");
    setSelectedIndex(0);
    setEffectiveIsOpen(true);
    document.body.style.overflow = "hidden";
  };

  const closePalette = () => {
    setEffectiveIsOpen(false);
    document.body.style.overflow = "";
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setSearchQuery(e.target.value);
    setSelectedIndex(0);
  };

  const handleCommandClick = (command: Command) => {
    command.action();
    closePalette();
  };

  // Group commands by category
  const groupedCommands = filteredCommands.reduce(
    (acc, cmd) => {
      if (!acc[cmd.category]) acc[cmd.category] = [];
      acc[cmd.category].push(cmd);
      return acc;
    },
    {} as Record<string, Command[]>
  );

  if (!effectiveIsOpen) return <> {children} </>;

  return (
    <>
      {children}
      {createPortal(
        <div
          className="fixed inset-0 z-50 flex items-start justify-center pt-16"
          onClick={closePalette}
          role="dialog"
          aria-modal="true"
          aria-label="Command palette"
        >
          {/* Backdrop */}
          <div
            className="absolute inset-0 bg-black/50 backdrop-blur-sm"
            onClick={closePalette}
            aria-hidden="true"
          />
          {/* Palette */}
          <div
            className="relative w-full max-w-2xl mx-4 bg-slate-900/95 backdrop-blur-xl border border-slate-700 rounded-xl shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="flex items-center gap-3 px-4 py-3 border-b border-slate-800">
              <SearchIcon size={20} className="text-slate-500" />
              <input
                ref={inputRef}
                type="text"
                value={searchQuery}
                onChange={handleInputChange}
                onKeyDown={handleKeyDown}
                placeholder="Type a command or search..."
                className="flex-1 bg-transparent text-white placeholder-slate-500 text-sm font-medium outline-none"
                autoComplete="off"
                spellCheck={false}
              />
              <KeyboardIcon size={18} className="text-slate-500" />
              <kbd className="px-2 py-1 text-xs bg-slate-800 rounded text-slate-400 font-mono">
                ⌘K
              </kbd>
              <button
                onClick={closePalette}
                className="p-1 text-slate-500 hover:text-white transition-colors"
                aria-label="Close command palette"
              >
                <XIcon size={18} />
              </button>
            </div>

            {/* Results */}
            <div className="max-h-96 overflow-y-auto">
              <ul
                ref={listRef}
                className="py-2"
                role="listbox"
                aria-label="Available commands"
              >
                {Object.entries(groupedCommands).map(([category, cmds]) => (
                  <React.Fragment key={category}>
                    <li
                      className="px-4 py-1.5 text-xs font-semibold text-slate-500 uppercase tracking-wider border-t border-slate-800 first:border-t-0"
                      aria-hidden="true"
                    >
                      {category}
                    </li>
                    {cmds.map((cmd, idx) => (
                      <li
                        key={cmd.id}
                        role="option"
                        aria-selected={selectedIndex === filteredCommands.indexOf(cmd)}
                        className={`flex items-center gap-3 px-4 py-2.5 text-sm ${
                          selectedIndex === filteredCommands.indexOf(cmd)
                            ? "bg-slate-800/50 text-white"
                            : "text-slate-300 hover:bg-slate-800/30"
                        } cursor-pointer`}
                        onClick={() => handleCommandClick(cmd)}
                        onMouseEnter={() =>
                          setSelectedIndex(filteredCommands.indexOf(cmd))
                        }
                      >
                        <span className="flex-1 font-medium">{cmd.label}</span>
                        <span className="text-slate-500 text-xs flex-1 text-right">
                          {cmd.description}
                        </span>
                        {cmd.shortcut && (
                          <kbd className="px-2 py-0.5 text-xs bg-slate-800 rounded text-slate-500 font-mono ml-2 whitespace-nowrap">
                            {cmd.shortcut}
                          </kbd>
                        )}
                        <ChevronRightIcon size={16} className="text-slate-600" />
                      </li>
                    ))}
                  </React.Fragment>
                ))}
              </ul>
              {filteredCommands.length === 0 && (
                <div className="px-4 py-8 text-center text-slate-500 text-sm">
                  No commands found
                </div>
              )}
            </div>

            {/* Footer hint */}
            <div className="px-4 py-2 border-t border-slate-800 text-center">
              <kbd className="px-2 py-1 text-xs bg-slate-800 rounded text-slate-500 font-mono">
                Esc
              </kbd>
              <span className="ml-2 text-xs text-slate-500">to close</span>
              <span className="mx-2 text-xs text-slate-600">•</span>
              <kbd className="px-2 py-1 text-xs bg-slate-800 rounded text-slate-500 font-mono">
                ↑↓
              </kbd>
              <span className="ml-2 text-xs text-slate-500">to navigate</span>
              <span className="mx-2 text-xs text-slate-600">•</span>
              <kbd className="px-2 py-1 text-xs bg-slate-800 rounded text-slate-500 font-mono">
                Enter
              </kbd>
              <span className="ml-2 text-xs text-slate-500">to select</span>
            </div>
          </div>
        </div>,
        document.body
      )}
    </>
  );
}

export function useCommandPalette() {
  // This hook can be used by components to register custom commands
  // For now, it's a placeholder for future extensibility
  return { registerCommand: () => {}, unregisterCommand: () => {} };
}