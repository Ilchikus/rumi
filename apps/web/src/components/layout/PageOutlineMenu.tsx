import type { ReactElement } from "react";
import { ListBullets } from "@phosphor-icons/react/dist/csr/ListBullets";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../ui/dropdown-menu";
import { EditorHeaderIconButton } from "./EditorHeaderIconButton";

/** One heading of the open page, as reported by the editor's live outline. */
export interface PageOutlineHeading {
  id: string;
  title: string;
  level: number;
}

interface PageOutlineMenuProps {
  headings: readonly PageOutlineHeading[];
  onNavigate: (id: string) => void;
}

// Each nesting level indents 1rem past the item's 0.5rem padding. Like editor
// list guides, every level an entry is nested under gets a vertical rule,
// placed just inside the parent entry's text start.
const ITEM_PADDING_REM = 0.5;
const INDENT_STEP_REM = 1;
const GUIDE_INSET_REM = 0.375;

/** Header control that lists the open page's headings in a dropdown. */
export function PageOutlineMenu({ headings, onNavigate }: PageOutlineMenuProps): ReactElement {
  const empty = headings.length === 0;
  const topLevel = empty ? 1 : Math.min(...headings.map((heading) => heading.level));

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild disabled={empty}>
        <EditorHeaderIconButton
          aria-label="On this page"
          title={empty ? "No headings on this page" : "On this page"}
          className="disabled:pointer-events-none disabled:opacity-40"
          data-rumi-page-outline-trigger=""
        >
          <ListBullets size={18} />
        </EditorHeaderIconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        aria-label="On this page"
        className="w-72 max-w-[calc(100vw-1.5rem)]"
        data-rumi-page-outline=""
      >
        <div className="px-2 pb-1 pt-1.5 text-xs font-medium text-muted-foreground">On this page</div>
        <div className="max-h-[min(70vh,32rem)] overflow-y-auto">
          {headings.map((heading) => {
            const depth = heading.level - topLevel;
            return (
              <DropdownMenuItem
                key={heading.id}
                textValue={heading.title}
                style={{ paddingLeft: `${ITEM_PADDING_REM + depth * INDENT_STEP_REM}rem` }}
                onSelect={() => onNavigate(heading.id)}
              >
                {Array.from({ length: depth }, (_, level) => (
                  <span
                    key={level}
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-y-0 w-px bg-border"
                    style={{ left: `${ITEM_PADDING_REM + level * INDENT_STEP_REM + GUIDE_INSET_REM}rem` }}
                    data-rumi-page-outline-guide=""
                  />
                ))}
                <span className="min-w-0 truncate">{heading.title}</span>
              </DropdownMenuItem>
            );
          })}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
