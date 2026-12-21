import { useEffect, useRef } from "react";
import { Check, Copy, Cpu, Link2, Smartphone, Terminal, X } from "lucide-react";
import { useAtlas } from "../lib/atlas-context";
import { copyToClipboard } from "../lib/clipboard";
import { useToast } from "../lib/toast";

export function InviteModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { inviteUrl, state, agentHubUrl } = useAtlas();
  const notify = useToast();
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKey);
    closeRef.current?.focus();
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKey);
    };
  }, [open, onClose]);

  if (!open) return null;

  const room = state.snapshot?.room;
  const code = room?.code ?? "••••••";
  const agentCommand = `npm run agent -- --hub ${agentHubUrl} --room ${code}`;
  const repoUrl = "https://github.com/IeatThreadrippersForBreakfast86/atlas-workspace";

  const copy = async (text: string, message: string) => {
    const ok = await copyToClipboard(text);
    notify(ok ? message : "Copy failed. Select the text and copy it by hand.");
  };

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <section
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="invite-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <button
          ref={closeRef}
          type="button"
          className="icon-btn modal__close"
          onClick={onClose}
          aria-label="Close"
        >
          <X size={18} />
        </button>

        <div className="modal__head">
          <span className="modal__badge">
            <Link2 size={18} />
          </span>
          <div>
            <span className="eyebrow">Invite</span>
            <h2 id="invite-title">Bring another device into Atlas</h2>
          </div>
        </div>

        <div className="invite-step">
          <div className="invite-step__head">
            <span className="invite-step__num">1</span>
            <div>
              <strong>Open this link on the phone</strong>
              <p>The app screen lives there. Use the same Wi-Fi as the hub for a local link.</p>
            </div>
          </div>
          <div className="copy-field">
            <span className="copy-field__icon">
              <Smartphone size={15} />
            </span>
            <input
              readOnly
              value={inviteUrl || "Waiting for the hub…"}
              onFocus={(event) => event.currentTarget.select()}
              aria-label="Invite link"
            />
            <button
              type="button"
              className="btn btn--primary btn--sm"
              disabled={!inviteUrl}
              onClick={() => void copy(inviteUrl, "Invite link copied")}
            >
              <Copy size={14} />
              Copy link
            </button>
          </div>
          <div className="invite-code-row">
            <span className="eyebrow">Room code</span>
            <span className="invite-code">{code}</span>
            <button
              type="button"
              className="text-btn"
              onClick={() => void copy(code, "Room code copied")}
            >
              <Copy size={13} /> Copy code
            </button>
          </div>
        </div>

        <div className="invite-step">
          <div className="invite-step__head">
            <span className="invite-step__num">2</span>
            <div>
              <strong>Run the agent on the computer</strong>
              <p>This lends the computer's processor and memory to the room.</p>
            </div>
          </div>
          <div className="code-box">
            <div className="code-box__top">
              <span>
                <Terminal size={13} /> Computer
              </span>
              <button
                type="button"
                className="code-box__copy"
                onClick={() => void copy(agentCommand, "Agent command copied")}
              >
                <Copy size={13} /> Copy
              </button>
            </div>
            <code>{agentCommand}</code>
          </div>
          <p className="invite-hint">
            First time on that computer?{" "}
            <a href={repoUrl} target="_blank" rel="noreferrer">
              Clone atlas-workspace
            </a>
            , run <code>npm install &amp;&amp; npm run build</code>, then run the command above.
          </p>
        </div>

        <div className="invite-note">
          <span className="invite-note__icon">
            <Cpu size={15} />
          </span>
          <p>
            <strong>Display stays, compute travels.</strong> The phone keeps the interface, touch
            input and screen. The computer only runs the wrapped compute job and sends the result
            back.
          </p>
        </div>

        {state.snapshot?.hosts.length === 0 ? (
          <div className="invite-offline">
            <Check size={14} />
            No host is online yet. Apps still work in local mode, on this device only.
          </div>
        ) : null}
      </section>
    </div>
  );
}
