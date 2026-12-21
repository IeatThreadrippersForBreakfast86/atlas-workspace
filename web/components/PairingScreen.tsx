import { useEffect, useState, type FormEvent } from "react";
import { ArrowRight, Check, CircleAlert, Link2, LoaderCircle, Radio } from "lucide-react";
import { LINK_GUIDE, normalizeRoomCode } from "../../src/sdk";
import { useAtlas } from "../lib/atlas-context";
import { AtlasLogo } from "./Logo";

function describeStateError(code: string | undefined, hubUrl: string | null): string | null {
  if (!code || !hubUrl) return null;
  switch (code) {
    case "ROOM_NOT_FOUND":
      return "The hub is online, but the saved room code is not valid. Clear the room code and press Connect.";
    case "PROTOCOL_MISMATCH":
      return "This app and the hub use different protocol versions. Update both, then try again.";
    case "ROOM_FULL":
      return "This hub is full. Close Atlas on another device, then try again.";
    default:
      return "Can't reach this hub yet. Check that Atlas is running on the computer and both devices use the same Wi-Fi.";
  }
}

/**
 * First screen in the native app (and in the ?app=1 browser test mode).
 * It pairs this screen with one Atlas hub on the local network.
 */
export function PairingScreen() {
  const { state, hubUrl, hubConfig, pairHub } = useAtlas();
  const [address, setAddress] = useState(hubUrl ?? "");
  const [room, setRoom] = useState(hubConfig?.room ?? "");
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // A saved hub that is still trying to connect may fail a moment later.
  const connectionError = formError ?? describeStateError(state.error?.code, hubUrl);
  const trying = Boolean(hubUrl) && !connectionError && !busy;

  useEffect(() => {
    // If the paired hub changes, keep the form in step with it.
    setAddress(hubUrl ?? "");
    setRoom(hubConfig?.room ?? "");
  }, [hubUrl, hubConfig]);

  const connect = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setFormError(null);
    try {
      await pairHub(address, room);
    } catch (error) {
      setFormError(error instanceof Error ? error.message : "Could not connect to that hub.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="splash pair-screen">
      <div className="splash__glow" aria-hidden="true" />
      <section className="pair-card" aria-labelledby="pair-title">
        <div className="pair-card__top">
          <AtlasLogo />
          <span className="pill pill--lime">
            <Radio size={12} /> Local network
          </span>
        </div>

        <div className="pair-card__head">
          <span className="eyebrow">
            <Link2 size={13} /> Atlas app
          </span>
          <h1 id="pair-title">
            Connect to your <span className="serif-accent">Atlas hub.</span>
          </h1>
          <p>
            Run Atlas on a computer that is on this Wi-Fi. Type its network address here. No
            account and no internet connection are needed.
          </p>
        </div>

        {trying ? (
          <div className="pair-status" role="status">
            <LoaderCircle size={15} className="spin" />
            <span>
              Looking for the hub at <code>{hubUrl}</code>…
            </span>
          </div>
        ) : null}

        {connectionError ? (
          <div className="inline-alert pair-alert" role="alert">
            <CircleAlert size={15} />
            <div>
              <strong>Connection not ready</strong>
              <span>{connectionError}</span>
            </div>
          </div>
        ) : null}

        <form className="pair-form" onSubmit={(event) => void connect(event)}>
          <div className="field">
            <label htmlFor="hub-address">Hub address</label>
            <input
              id="hub-address"
              name="hub"
              type="text"
              inputMode="url"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              placeholder="192.168.1.20:3000"
              value={address}
              onChange={(event) => setAddress(event.target.value)}
              required
            />
            <small>
              Use the Network address the hub prints, for example <code>192.168.1.20:3000</code>.
              If you leave out the port, Atlas uses 3000.
            </small>
          </div>

          <div className="pair-form__row">
            <div className="field">
              <label htmlFor="hub-room">Room code (optional)</label>
              <input
                id="hub-room"
                name="room"
                type="text"
                autoCapitalize="characters"
                autoCorrect="off"
                spellCheck={false}
                maxLength={12}
                placeholder="Leave empty for the home room"
                value={room}
                onChange={(event) => setRoom(normalizeRoomCode(event.target.value))}
              />
              <small>Leave this empty unless the hub uses a different room.</small>
            </div>

            <button type="submit" className="btn btn--primary btn--lg pair-submit" disabled={busy}>
              {busy ? (
                <>
                  <LoaderCircle size={17} className="spin" /> Checking…
                </>
              ) : (
                <>
                  Connect <ArrowRight size={17} />
                </>
              )}
            </button>
          </div>
        </form>

        <ul className="pair-tips">
          <li>
            <Check size={14} />
            <span>Use the same Wi-Fi or LAN. Both devices must reach each other.</span>
          </li>
          <li>
            <Check size={14} />
            <span>
              Atlas is tuned for a {LINK_GUIDE.targetMbps} Mbps local link. Use 5 GHz Wi-Fi or
              Ethernet; no internet is needed.
            </span>
          </li>
          <li>
            <Check size={14} />
            <span>
              No computer online yet? Start the host agent with <code>npm run demo</code> on the
              computer, then connect again.
            </span>
          </li>
        </ul>
      </section>
    </div>
  );
}
