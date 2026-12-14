// Reopen and Forget for the folder this browser remembers. Both documents show it: the main page
// (to reopen it in the local folder document) and the local folder document itself.

import type { MessageRef } from "../i18n/translate";
import { useT } from "../i18n/LocaleProvider";
import type { RememberedFolder } from "../source/folder-memory";
import { say } from "./errorText";

export function RememberedFolderSection({
  folder,
  reopenMessage,
  onReopen,
  onForget,
}: {
  readonly folder: RememberedFolder;
  readonly reopenMessage: MessageRef | null;
  readonly onReopen: () => void;
  readonly onForget: () => void;
}) {
  const t = useT();
  return (
    <section className="remembered-folder" aria-labelledby="remembered-heading">
      <h2 id="remembered-heading">{t("settings.rememberedHeading")}</h2>
      <p className="note">{t("settings.forgetNote", { name: folder.name })}</p>
      <button type="button" onClick={onReopen}>
        {t("welcome.reopenLocal", { name: folder.name })}
      </button>
      <button type="button" onClick={onForget}>
        {t("welcome.forgetLocal")}
      </button>
      {reopenMessage !== null && (
        <p className="error" role="alert">
          {say(reopenMessage, t)}
        </p>
      )}
    </section>
  );
}
