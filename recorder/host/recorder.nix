{ config, lib, pkgs, ... }:

let
  cfg = config.recorder;
  dataDir = "/var/lib/mctrot";
  services = lib.escapeShellArgs cfg.dataServices;

  # Empties the Volume: back to the "fresh out of the box" state. Keeps
  # everything that isn't event data (config, secrets, SSH keys, HTTPS
  # certificates), so the box stays deployable, and the radio show
  # (station/), which is uploaded by hand and isn't event data. Run from
  # the laptop with
  # `nix run .#wipe`, or on the box as `mctrot-wipe`.
  wipe = pkgs.writeShellApplication {
    name = "mctrot-wipe";
    runtimeInputs = with pkgs; [ coreutils findutils util-linux systemd ];
    text = ''
      data=${dataDir}
      if ${lib.boolToString cfg.live}; then
        echo "recorder.live is on: refusing to delete event data." >&2
        echo "Turn it off in host/configuration.nix and deploy first." >&2
        exit 1
      fi
      if ! mountpoint -q "$data"; then
        echo "$data is not mounted (is the Volume attached?); refusing." >&2
        exit 1
      fi

      shopt -s nullglob dotglob
      items=()
      for item in "$data"/*; do
        case "$(basename "$item")" in
          lost+found|station) ;;
          *) items+=("$item") ;;
        esac
      done
      if [ ''${#items[@]} -eq 0 ]; then
        echo "$data is already empty."
      else
        echo "This deletes everything under $data on $(hostname) except the radio show (station/):"
        du -sh "''${items[@]}"
      fi
      echo "Services stopped and restarted around it: ${services}"
      read -r -p 'Type "wipe" to continue: ' answer
      [ "$answer" = wipe ] || { echo "Aborted; nothing deleted."; exit 1; }

      systemctl stop ${services}
      find "$data" -mindepth 1 -maxdepth 1 ! -name lost+found ! -name station -exec rm -rf {} +
      systemctl start ${services}
      echo "Done: $data is empty and the services are back up."
    '';
  };
in
{
  options.recorder = {
    live = lib.mkOption {
      type = lib.types.bool;
      default = false;
      description = ''
        The event is on: protect its data. Refuses `mctrot-wipe` and
        `mctrot-dislocate`, and a schema change stops the API instead of
        setting the database aside.
      '';
    };
    curtain = lib.mkOption {
      type = lib.types.nullOr (
        lib.types.strMatching "[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[+-][0-9]{2}:[0-9]{2}"
      );
      default = null;
      example = "2027-01-02T04:40:00-05:00";
      description = ''
        When the attempt's page opens to the public, with the UTC offset.
        Until then the API gives its data only to a browser signed in at
        /post, and the page (its own `curtain`, the same time) shows a
        countdown. Null: always open.
      '';
    };
    dataServices = lib.mkOption {
      type = lib.types.listOf lib.types.str;
      default = [ ];
      description = ''
        Units that read or write ${dataDir}. mctrot-wipe stops them
        before emptying it and starts them again after. Each service's
        module adds itself here.
      '';
    };
    routePlan = lib.mkOption {
      type = lib.types.nullOr lib.types.path;
      default = null;
      example = lib.literalExpression "../route-plan.gpx";
      description = ''
        The route plan: a GPX from the simulator's GPX download, whose
        waypoints are the stores Visit taps are matched against (see
        DESIGN.md, "Visits"). A hand-written GPX works for a test walk.
        Converted to JSON when the system is built (tools/route_plan.py).
        Null: no stores, so no tap can match.
      '';
    };
  };

  config.environment.systemPackages = [ wipe ];
}
