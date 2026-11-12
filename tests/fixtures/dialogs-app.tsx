// The dashboard's own dialog components, drawn in a bare page for tests/dialog-keyboard.test.ts.
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { ConfirmProvider, useConfirm } from "../../apps/dashboard/src/Confirm";
import { Dialog } from "../../apps/dashboard/src/pages/CatalogEditor";
import { Select } from "../../apps/dashboard/src/Select";
import { installDialogFocus } from "../../apps/dashboard/src/dialogFocus";

declare global {
  interface Window {
    answers: (string | null)[];
    closedDrawer: number;
  }
}
window.answers = [];
window.closedDrawer = 0;

function Drawer({ onClose }: { onClose: () => void }) {
  // Drawn as ItemDrawer draws it: a scrim beside the form, and its own Escape.
  const [size, setSize] = useState("m");
  return (
    <div className="drawer-layer">
      <div className="drawer-scrim" onClick={onClose} />
      <form className="drawer" aria-label="Edit Lamb Chops">
        <header className="drawer-head">
          <h2>Lamb Chops</h2>
        </header>
        <input id="drawer-name" defaultValue="Lamb Chops" />
        <Select value={size} onChange={(e) => setSize(e.target.value)} aria-label="Size">
          <option value="s">Small</option>
          <option value="m">Medium</option>
        </Select>
        <button type="button" id="drawer-close" onClick={onClose}>
          Close
        </button>
      </form>
    </div>
  );
}

function App() {
  const ask = useConfirm();
  const [dialog, setDialog] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [section, setSection] = useState("grills");
  return (
    <>
      <button id="archive" onClick={async () => window.answers.push(await ask({ title: "Archive this item?", confirmLabel: "Archive", danger: true }))}>
        Archive
      </button>
      <button id="rename" onClick={async () => window.answers.push(await ask({ title: "Rename section", field: { label: "Name", initial: "Grills" } }))}>
        Rename
      </button>
      <button id="new-dish" onClick={() => setDialog(true)}>
        New dish
      </button>
      <button
        id="edit-dish"
        onClick={() => {
          setDrawer(true);
        }}
      >
        Edit dish
      </button>
      {dialog && (
        <Dialog title="New dish" submitLabel="Add" busy={false} error={null} onClose={() => setDialog(false)} onSubmit={() => setDialog(false)}>
          <label>
            Name
            <input id="dish-name" />
          </label>
          <Select value={section} onChange={(e) => setSection(e.target.value)} aria-label="Section">
            <option value="grills">Grills</option>
            <option value="sides">Sides</option>
          </Select>
        </Dialog>
      )}
      {drawer && (
        <Drawer
          onClose={() => {
            window.closedDrawer++;
            setDrawer(false);
          }}
        />
      )}
    </>
  );
}

installDialogFocus();
createRoot(document.getElementById("root")!).render(
  <ConfirmProvider>
    <App />
  </ConfirmProvider>,
);
