// Setting backups up for the first time: the folder and the new recovery key. The setup's page and
// Settings show the same fields.
import type { Backups, OnlyFolder, RecoveryKey } from "@cairn/shared";
import { useEffect, useState } from "react";
import { backupProblem, onServer, saveBackups, type BackupProblem } from "./backups.ts";
import { copySecret, pickBackupFolder, suggestBackupFolder, type BackupFolder } from "./desktop.ts";
import type { Pairing } from "./pairing.ts";
import { newRecoveryKey } from "./recovery-key.ts";
import { Button, Checkbox, CopyButton, ListRow, RowList } from "./ui.tsx";

/** `only`: the one folder there is, on a server in a container; undefined until that's known. */
export function useNewBackups(pairing: Pairing, only?: OnlyFolder | null) {
  const [key] = useState(newRecoveryKey);
  const [keySaved, setKeySaved] = useState(false);
  /** Undefined while this PC looks for a drive to suggest. */
  const [folder, setFolder] = useState<BackupFolder | null | undefined>(undefined);
  const [picking, setPicking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<BackupProblem | null>(null);

  useEffect(() => {
    if (only !== null) return;
    void suggestBackupFolder()
      .catch(() => null)
      // One that was chosen in the meantime stays.
      .then((found) => setFolder((f) => f ?? found));
  }, [only]);

  const choose = async () => {
    setPicking(true);
    const picked = await pickBackupFolder().catch(() => null);
    setPicking(false);
    if (!picked) return;
    setFolder(picked);
    setProblem(null);
  };

  /** Null if it didn't work; then everything is still there to try again. */
  const save = async (): Promise<Backups | null> => {
    const to = only ?? folder?.path;
    if (!to || saving) return null;
    setSaving(true);
    setProblem(null);
    try {
      return await saveBackups(pairing, to, key);
    } catch (err) {
      setProblem(backupProblem(err, only));
      return null;
    } finally {
      setSaving(false);
    }
  };

  return {
    key,
    keySaved,
    setKeySaved,
    only,
    folder,
    choose,
    busy: picking || saving,
    saving,
    problem,
    ready: Boolean(only ?? folder) && keySaved && !picking && !saving,
    save,
  };
}

export type NewBackups = ReturnType<typeof useNewBackups>;

/** `size` is the buttons'. */
export function BackupFields({ backups, size }: { backups: NewBackups; size: "md" | "touch" }) {
  const { folder, only } = backups;
  const problem = backups.problem?.folder ? backups.problem : null;
  return (
    <>
      <RowList>
        {only !== null ? (
          <ListRow
            roomy
            label="Backup folder"
            detail={only ? onServer(only) : "Checking…"}
            below={<FolderNote problem={problem} sameDisk={only?.same_drive ?? false} only />}
          />
        ) : (
          <ListRow
            roomy
            label="Backup folder"
            detail={folder?.path ?? (folder === null ? "Not chosen" : "Checking…")}
            below={<FolderNote problem={problem} sameDisk={folder?.same_disk ?? false} />}
          >
            <Button
              kind="secondary"
              size={size}
              disabled={backups.busy}
              onClick={() => void backups.choose()}
            >
              {folder ? "Change" : "Choose"}
            </Button>
          </ListRow>
        )}
      </RowList>
      <RowList>
        <ListRow
          roomy
          label="Recovery key"
          detail="Keep it in your password manager. No backup opens without it."
          below={<KeyText value={backups.key} />}
        >
          <CopyButton secret text={backups.key} size={size} />
        </ListRow>
      </RowList>
      <Checkbox
        label="I saved the key"
        checked={backups.keySaved}
        disabled={backups.saving}
        onChange={backups.setKeySaved}
      />
    </>
  );
}

/** What's wrong with the folder, or what it doesn't protect from. */
export function FolderNote({
  problem,
  sameDisk,
  only = false,
}: {
  problem: BackupProblem | null;
  sameDisk: boolean;
  /** It's chosen on the server, outside of Cairn. */
  only?: boolean;
}) {
  if (problem) {
    return (
      <p className="error" role="alert">
        {problem.text}
      </p>
    );
  }
  if (!sameDisk) return null;
  return (
    <p className="attention">
      This is the same drive as Cairn, so it won't help if that drive fails.
      {only && " To change it, set CAIRN_BACKUPS in .env on the server."}
    </p>
  );
}

/** Selected and copied by hand, it's kept out of the clipboard's history too, as by CopyButton. */
export const KeyText = ({ value }: { value: RecoveryKey }) => (
  <p
    className="recovery-key"
    onCopy={(e) => {
      e.preventDefault();
      void copySecret(value).catch(() => undefined);
    }}
  >
    {value}
  </p>
);
