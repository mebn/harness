import { Folder, FolderPlus } from "lucide-react";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { useAddWorkspace } from "@/components/sidebar/project-sidebar";
import { useGroups, useSidebarOrder } from "@/stores/group-store";
import { useLayout } from "@/stores/layout-store";

/** Picks the workspace for a new group (Ctrl/⌘+Shift+N), in sidebar order. */
export function WorkspacePicker() {
  const open = useLayout((s) => s.pickWorkspace);
  const setOpen = useLayout((s) => s.setPickWorkspace);
  const order = useSidebarOrder();
  const addWorkspace = useAddWorkspace();

  const pick = (projectId: string) => {
    setOpen(false);
    void useGroups.getState().newGroup(projectId);
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="top-[20%] translate-y-0 overflow-hidden p-0 sm:max-w-md" showCloseButton={false}>
        <DialogTitle className="sr-only">New group in…</DialogTitle>
        <DialogDescription className="sr-only">Pick the workspace for the new group</DialogDescription>
        <Command className="[&_[cmdk-group-heading]]:text-muted-foreground">
          <CommandInput placeholder="New group in…" />
          <CommandList className="max-h-[min(60vh,360px)]">
            <CommandEmpty>No workspace</CommandEmpty>
            <CommandGroup heading="Workspaces">
              {order.map(({ node }) => (
                <CommandItem key={node.project.id} value={`${node.project.name} ${node.project.path}`} onSelect={() => pick(node.project.id)}>
                  <Folder />
                  <span className="truncate">{node.project.name}</span>
                  <span className="ml-auto max-w-[55%] truncate text-xs text-muted-foreground">{node.project.path}</span>
                </CommandItem>
              ))}
              <CommandItem
                value="add workspace folder"
                onSelect={() => {
                  setOpen(false);
                  void addWorkspace();
                }}
              >
                <FolderPlus /> Add workspace…
              </CommandItem>
            </CommandGroup>
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  );
}
