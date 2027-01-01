port module Live exposing (main)

{-| A McTrot attempt's page: live, where I am during it, or replayed
afterwards.

Live, it polls the recorder's `GET /live` (recorder/api/src/live.ts;
contract in recorder/api/live.schema.json) every 15 seconds. With an
`archive` flag, it's the replay of a finished event instead
(mctrot.nyc/zach-rose/2026-11-21, website/zach-rose/2026-11-21/index.html):
no recorder, one JSON file (recorder/export/export-archive.ts) holding
everything /live showed and when, and a scrubber over the page that sets
the moment shown. Every view is drawn from what /live would have
answered then (see REPLAY).

One program for five addresses under the page's own (the `base` flag,
e.g. "/zach-rose/2026-11-21"), routed here (Netlify serves the page for all
of them; website/_redirects):

  - the base: everything on one page
  - base/map, base/blog, base/timeline, base/stats: one view each,
    taking over the page

All five share the title, the radio and the tab switcher.
Switching tabs doesn't reload the page, so the radio keeps playing.

Elm runs in its own element (Browser.element), not over the whole page
(Browser.application): browser extensions add things to <body>, and an
application, which owns the body, crashes when they do. So the address
is handled here through two ports and a few lines in the page:
`navigate` (pushState) and `pathChanged` (Back and Forward).

-}

import Array exposing (Array)
import Browser
import Browser.Dom
import Browser.Events
import Burndown
import Html exposing (Html)
import Html.Attributes as Attr
import Html.Events as Events
import Html.Keyed
import Http
import Icon
import Json.Decode as Decode exposing (Decoder)
import Dict
import Food
import Guests
import LiveMapData
import NewYorkTime
import Process
import Projection
import Radio
import SnapToStreets
import Simplify
import SolarTime
import Status
import Svg exposing (Svg)
import Svg.Attributes as SvgAttr
import Svg.Events
import Svg.Lazy
import Task
import Time


main : Program Flags Model Msg
main =
    Browser.element
        { init = init
        , update = update
        , view = view
        , subscriptions = subscriptions
        }


{-| Show this path in the address bar (a new history entry), and set the
page's title.
-}
port navigate : { path : String, title : String } -> Cmd msg


{-| The page's title, for the first view.
-}
port setTitle : String -> Cmd msg


{-| The path after Back or Forward.
-}
port pathChanged : (String -> msg) -> Sub msg



-- ROUTES


type Route
    = Overview
    | MapTab
    | BlogTab
    | TimelineTab
    | StatsTab


{-| Where the page is (`base`: its address, /<mctrotter>/<date>, e.g.
"/zach-rose/2026-11-21"), the attempt's name, which its McTrotter gave it
(`name`, e.g. "McTrot 5"), and the overview's title (e.g. "McTrot 5 ·
November 21, 2026"); the views are "McTrot 5 · Map" and so on. `walk3d`:
whether the walk is at base/3d too (walk3d/, a page of its own).
-}
type alias Site =
    { base : String
    , name : String
    , title : String
    , walk3d : Bool
    }


{-| The base (or base/index.html, as a plain file server may have it) is
the overview; anything unknown under it shows it too.
-}
routeFromPath : Site -> String -> Route
routeFromPath site path =
    let
        rest =
            if String.startsWith site.base path then
                String.dropLeft (String.length site.base) path

            else
                path
    in
    tabs
        |> List.filter (\( _, _, segment ) -> rest == "/" ++ segment || rest == "/" ++ segment ++ "/")
        |> List.head
        |> Maybe.map (\( route, _, _ ) -> route)
        |> Maybe.withDefault Overview


pathOf : Site -> Route -> String
pathOf site route =
    case List.filter (\( r, _, _ ) -> r == route) tabs of
        ( _, _, segment ) :: _ ->
            site.base ++ "/" ++ segment

        [] ->
            site.base


titleOf : Site -> Route -> String
titleOf site route =
    case List.filter (\( r, _, _ ) -> r == route) tabs of
        ( _, label, _ ) :: _ ->
            site.name ++ " · " ++ label

        [] ->
            site.title


{-| The views: route, label, and address under the page's.
-}
tabs : List ( Route, String, String )
tabs =
    [ ( MapTab, "Map", "map" )
    , ( BlogTab, "Blog", "blog" )
    , ( TimelineTab, "Timeline", "timeline" )
    , ( StatsTab, "Stats", "stats" )
    ]


routeName : Route -> String
routeName route =
    case route of
        Overview ->
            "overview"

        MapTab ->
            "map"

        BlogTab ->
            "blog"

        TimelineTab ->
            "timeline"

        StatsTab ->
            "stats"


{-| `api`: the recorder's base URL, e.g. "https://api.mctrot.nyc".
-}
type alias Flags =
    { api : String

    -- Opened before the curtain rose (?backstage): /live only answers with
    -- my session cookie.
    , backstage : Bool
    , radio : Radio.Flags

    -- location.pathname: which view to start on
    , path : String

    -- location.origin, e.g. "https://mctrot.nyc": where signing in returns to
    , origin : String

    -- location.hash: what to do after signing in (#like=…, Guests.elm)
    , hash : String

    -- The archive's JSON, to replay a finished event; Nothing: live.
    , archive : Maybe String

    -- The page's address, the attempt's name, and the overview's title
    -- (see Site).
    , base : String
    , name : String
    , title : String
    , walk3d : Bool

    -- A replay's line across the top of its bar: "Archived November 23, 2026".
    , archived : String

    -- Why a replayed attempt was disqualified, if it was: what happened
    -- (in pieces, any of them linked to an address or to a post), and the
    -- rule it broke (linked to
    -- it), shown in a note over the page (viewDisqualified). Nothing: it
    -- wasn't.
    , disqualified : Maybe Disqualification
    }


type alias Disqualification =
    { reason : List { text : String, href : Maybe String, post : Maybe String }
    , rule : String
    }



-- /live RESPONSE (see recorder/api/live.schema.json)


type alias LiveResponse =
    { serverTs : Int
    , position : Maybe Position
    , attempt : Maybe Attempt
    , stores : List Store

    -- The planned walking route, from the route plan's GPX.
    , plannedTrack : List ( Float, Float )
    , track : List (List ( Float, Float ))
    , visits : List Visit
    , posts : List Post
    , weather : Maybe Weather
    , sun : Sun
    , sky : List SkySquare

    -- McTrot radio's now playing; Nothing without a program.
    , radio : Maybe Radio.OnAir
    }


{-| The sky's colour overhead or low in one direction ("NE"), simulated by
the recorder from the sun's position and the latest weather
(recorder/export/sky.ts).
-}
type alias SkySquare =
    { label : String
    , color : String
    }


{-| The latest reading in central Manhattan (Open-Meteo, every 15 minutes).
-}
type alias Weather =
    { place : String
    , observedAt : Int
    , temperatureF : Maybe Float
    , feelsLikeF : Maybe Float
    , summary : Maybe String
    , windMph : Maybe Float
    , gustMph : Maybe Float
    , windFrom : Maybe String
    }


{-| Today's sun times in New York, ms since epoch. A twilight that doesn't
happen (never, at this latitude) is Nothing.
-}
type alias Sun =
    { astronomicalDawn : Maybe Int
    , nauticalDawn : Maybe Int
    , civilDawn : Maybe Int
    , sunrise : Maybe Int
    , solarNoon : Int
    , sunset : Maybe Int
    , civilDusk : Maybe Int
    , nauticalDusk : Maybe Int
    , astronomicalDusk : Maybe Int
    }


{-| A post, newest first in the list: text, or a photo, video or voice
note once the server has processed it.
-}
type alias Post =
    { id : String
    , ts : Int
    , content : PostContent

    -- Where I was, as (lat, lon), from the GPS track; Nothing when unknown.
    , at : Maybe ( Float, Float )
    }


type PostContent
    = Text String
      -- full size, thumbnail
    | Photo String (Maybe String)
      -- the .mp4, its poster frame
    | Video String (Maybe String)
    | Voice String
    | Pair PairMedia


{-| A DoubleTake pair: the back (A) and front (B) cameras, filmed at once.
`cut` is one video that switches cameras halfway, in the pair's order;
`first` and `second` are the two clips in that order, for the
side-by-side player on wide screens (js/pair-player.js).
-}
type alias PairMedia =
    { cut : Clip
    , first : Clip
    , second : Clip
    }


type alias Clip =
    { url : String
    , posterUrl : Maybe String
    }


type alias Position =
    { ts : Int
    , lat : Float
    , lon : Float
    , accuracy : Maybe Float
    }


type alias Attempt =
    { startedAt : Int
    , endedAt : Maybe Int
    }


{-| A store in the route plan, in planned order, with its planned arrival
and departure (ms since epoch; Nothing in a hand-written plan). Its id is
McDonald's national store number. An archive has each store's weekly hours
as they were that day (see storeWindows); live, there are none.
-}
type alias Store =
    { id : String
    , name : String
    , address : String
    , lat : Float
    , lon : Float
    , arrive : Maybe Int
    , depart : Maybe Int
    , openWindows : Maybe (List ( Int, Int ))
    }


{-| A McDonald's done: when I tapped Eaten, which is when it counts, and when
I ordered there, near enough when I got there. On November 21, 2026 there was
one check-in for both, matched to a store by GPS.
-}
type alias Visit =
    { tapTs : Int
    , arrivedAt : Int
    , match : Match

    -- From its receipts; Nothing without one.
    , food : Maybe (List Food.Item)
    }


type Match
    = Matched String
    | Pending
    | Unmatched
      -- Not open (Rules: may skip ordering), so passed by: done, but
      -- nothing eaten. Only from an archive (recorder/export/<mctrotter>/<date>/skips.json).
    | Skipped String


{-| Whether a visit counts for this store: eaten at, or skipped.
-}
doneAt : String -> Visit -> Bool
doneAt id visit =
    visit.match == Matched id || visit.match == Skipped id


{-| The stores skipped by then.
-}
skippedIds : LiveResponse -> List String
skippedIds response =
    List.filterMap
        (\v ->
            case v.match of
                Skipped id ->
                    Just id

                _ ->
                    Nothing
        )
        response.visits


liveDecoder : Decoder LiveResponse
liveDecoder =
    Decode.succeed LiveResponse
        |> andMap (Decode.field "serverTs" Decode.int)
        |> andMap (Decode.field "position" (Decode.nullable positionDecoder))
        |> andMap (Decode.field "attempt" (Decode.nullable attemptDecoder))
        |> andMap (Decode.field "stores" (Decode.list storeDecoder))
        -- Optional: a recorder from before the planned route sends none.
        |> andMap (Decode.oneOf [ Decode.field "plannedTrack" (Decode.list latLonDecoder), Decode.succeed [] ])
        |> andMap (Decode.field "track" (Decode.list (Decode.list latLonDecoder)))
        |> andMap (Decode.field "visits" (Decode.list visitDecoder))
        |> andMap (Decode.field "posts" (Decode.list postDecoder))
        |> andMap (Decode.field "weather" (Decode.nullable weatherDecoder))
        |> andMap (Decode.field "sun" sunDecoder)
        |> andMap
            (Decode.at [ "sky", "squares" ]
                (Decode.list
                    (Decode.map2 SkySquare
                        (Decode.field "label" Decode.string)
                        (Decode.field "color" Decode.string)
                    )
                )
            )
        -- Optional: a recorder from before the radio's program sends none.
        |> andMap (Decode.oneOf [ Decode.field "radio" (Decode.nullable Radio.onAirDecoder), Decode.succeed Nothing ])



andMap : Decoder a -> Decoder (a -> b) -> Decoder b
andMap =
    Decode.map2 (|>)


weatherDecoder : Decoder Weather
weatherDecoder =
    Decode.at [ "place", "name" ] Decode.string |> Decode.andThen weatherAtDecoder


{-| A reading's fields, for the place given: the archive names the place
once, not in every reading.
-}
weatherAtDecoder : String -> Decoder Weather
weatherAtDecoder place =
    let
        maybe field decoder =
            Decode.field field (Decode.nullable decoder)
    in
    Decode.succeed (Weather place)
        |> andMap (Decode.field "observedAt" Decode.int)
        |> andMap (maybe "temperatureF" Decode.float)
        |> andMap (maybe "feelsLikeF" Decode.float)
        |> andMap (maybe "summary" Decode.string)
        |> andMap (maybe "windMph" Decode.float)
        |> andMap (maybe "gustMph" Decode.float)
        |> andMap (maybe "windFrom" Decode.string)


sunDecoder : Decoder Sun
sunDecoder =
    let
        maybe field =
            Decode.field field (Decode.nullable Decode.int)
    in
    Decode.succeed Sun
        |> andMap (maybe "astronomicalDawn")
        |> andMap (maybe "nauticalDawn")
        |> andMap (maybe "civilDawn")
        |> andMap (maybe "sunrise")
        |> andMap (Decode.field "solarNoon" Decode.int)
        |> andMap (maybe "sunset")
        |> andMap (maybe "civilDusk")
        |> andMap (maybe "nauticalDusk")
        |> andMap (maybe "astronomicalDusk")


{-| A point of the track: [lat, lon].
-}
latLonDecoder : Decoder ( Float, Float )
latLonDecoder =
    Decode.map2 Tuple.pair (Decode.index 0 Decode.float) (Decode.index 1 Decode.float)


postDecoder : Decoder Post
postDecoder =
    Decode.map4 Post
        (Decode.field "id" Decode.string)
        (Decode.field "ts" Decode.int)
        (Decode.field "type" Decode.string |> Decode.andThen postContentDecoder)
        (Decode.oneOf
            [ Decode.field "at" (Decode.nullable (Decode.map2 Tuple.pair (Decode.field "lat" Decode.float) (Decode.field "lon" Decode.float)))
            , Decode.succeed Nothing
            ]
        )


postContentDecoder : String -> Decoder PostContent
postContentDecoder postType =
    let
        media field =
            Decode.at [ "media", field ]

        optional field =
            media field (Decode.nullable Decode.string)
    in
    case postType of
        "text" ->
            Decode.map Text (Decode.field "text" Decode.string)

        "photo" ->
            Decode.map2 Photo (media "url" Decode.string) (optional "thumbUrl")

        "video" ->
            Decode.map2 Video (media "url" Decode.string) (optional "posterUrl")

        "voice" ->
            Decode.map Voice (media "url" Decode.string)

        "pair" ->
            Decode.map3
                (\cut order ( a, b ) ->
                    if order == "BA" then
                        Pair { cut = cut, first = b, second = a }

                    else
                        Pair { cut = cut, first = a, second = b }
                )
                (Decode.map2 Clip (media "url" Decode.string) (optional "posterUrl"))
                (Decode.at [ "pair", "order" ] Decode.string)
                (Decode.map2 Tuple.pair (Decode.at [ "pair", "a" ] clipDecoder) (Decode.at [ "pair", "b" ] clipDecoder))

        other ->
            Decode.fail ("unknown post type " ++ other)


clipDecoder : Decoder Clip
clipDecoder =
    Decode.map2 Clip
        (Decode.field "url" Decode.string)
        (Decode.field "posterUrl" (Decode.nullable Decode.string))


attemptDecoder : Decoder Attempt
attemptDecoder =
    Decode.map2 Attempt
        (Decode.field "startedAt" Decode.int)
        (Decode.field "endedAt" (Decode.nullable Decode.int))


storeDecoder : Decoder Store
storeDecoder =
    Decode.map8 Store
        (Decode.field "id" Decode.string)
        (Decode.field "name" Decode.string)
        (Decode.field "address" Decode.string)
        (Decode.field "lat" Decode.float)
        (Decode.field "lon" Decode.float)
        -- Optional: a recorder from before planned times sends none.
        (Decode.oneOf [ Decode.field "arrive" (Decode.nullable Decode.int), Decode.succeed Nothing ])
        (Decode.oneOf [ Decode.field "depart" (Decode.nullable Decode.int), Decode.succeed Nothing ])
        (Decode.maybe
            (Decode.field "openWindows"
                (Decode.list (Decode.map2 Tuple.pair (Decode.index 0 Decode.int) (Decode.index 1 Decode.int)))
            )
        )


visitDecoder : Decoder Visit
visitDecoder =
    Decode.map4 Visit
        (Decode.field "tapTs" Decode.int)
        (Decode.oneOf [ Decode.field "orderedAt" Decode.int, Decode.field "tapTs" Decode.int ])
        matchDecoder
        -- Optional: an archive from before receipts has none.
        (Decode.oneOf [ Decode.field "food" (Decode.nullable Food.decoder), Decode.succeed Nothing ])


matchDecoder : Decoder Match
matchDecoder =
    Decode.field "status" Decode.string
        |> Decode.andThen
            (\statusName ->
                case statusName of
                    "matched" ->
                        Decode.map Matched (Decode.field "storeId" Decode.string)

                    "pending" ->
                        Decode.succeed Pending

                    "unmatched" ->
                        Decode.succeed Unmatched

                    "skipped" ->
                        Decode.map Skipped (Decode.field "storeId" Decode.string)

                    other ->
                        Decode.fail ("unknown visit status " ++ other)
            )


positionDecoder : Decoder Position
positionDecoder =
    Decode.map4 Position
        (Decode.field "ts" Decode.int)
        (Decode.field "lat" Decode.float)
        (Decode.field "lon" Decode.float)
        (Decode.field "accuracy" (Decode.nullable Decode.float))



-- MODEL


type alias Model =
    { api : String
    , backstage : Bool
    , latest : Maybe Fetched
    , failing : Bool
    , now : Maybe Time.Posix
    , radio : Radio.Model

    -- What the phone's lock screen was last told is on (Radio.announce).
    , announced : Maybe Radio.NowPlaying
    , route : Route
    , zoom : Float

    -- The zoom Manhattan's outline is simplified for (see boroughAt):
    -- catches up with `zoom` just after the map's been drawn at it.
    , outlineZoom : Float
    , drag : Maybe Drag
    , dragged : Bool

    -- Two fingers on the map: their distance when the last zoom step
    -- began (see Touch).
    , pinch : Maybe Float

    -- One finger down on the map: where and when, to tell a tap from a
    -- scroll; and the last tap, for a double-tap.
    , touchStart : Maybe Tap
    , lastTap : Maybe Tap

    -- The Stats tile filling the screen, if one is.
    , maximized : Maybe Tile

    -- The timeline: how far it's scrolled (for its day strip), a mouse
    -- drag of it (where the mouse was pressed, how far it was scrolled),
    -- and whether it's been scrolled to now since the tab opened.
    , timelineVisible : Maybe Burndown.Visible
    , timelineDrag : Maybe ( Float, Float )
    , timelinePlaced : Bool
    , focused : Maybe Focused
    , walked : List (List ( Float, Float ))

    -- Guests' likes and comments under posts (src/Guests.elm).
    , guests : Guests.Model
    , origin : String

    -- The archive being replayed, if this is one (see REPLAY), and the
    -- line over its scrubber.
    , replay : Replay
    , archived : String

    -- Why the replayed attempt was disqualified, if it was, and whether its
    -- note has been closed (for this visit only).
    , disqualified : Maybe Disqualification
    , dqDismissed : Bool

    -- The zoomed-in map gliding back to the red line's tip (followTip),
    -- and a step of that under way (its measuring takes a few frames; a
    -- second one meanwhile would act on stale measurements and overshoot).
    , followingTip : Bool
    , followStepping : Bool
    , site : Site
    }


{-| A drag of the map with the mouse: where the pointer was pressed and how
far the map was scrolled then.
-}
type alias Drag =
    { x : Float
    , y : Float
    , scrollX : Float
    , scrollY : Float
    }


{-| A finger on the map, in the window's coordinates, and when (the
event's timeStamp, ms).
-}
type alias Tap =
    { x : Float
    , y : Float
    , at : Float
    }


{-| A touch event on the map: the fingers still down (each at x, y), and
for touchend the one just lifted.
-}
type alias Touch =
    { down : List ( Float, Float )
    , lifted : Maybe ( Float, Float )
    , at : Float
    }


{-| What a zoom keeps in place: a point in the page's coordinates, and where
it falls across the map's box (0 to 1 each way).
-}
type alias Anchor =
    { x : Float
    , y : Float
    , fx : Float
    , fy : Float
    }


{-| A response and when this browser received it, so a position's age can
be counted from the server's clock rather than the viewer's (which may be
wrong).
-}
type alias Fetched =
    { response : LiveResponse
    , receivedAt : Time.Posix
    }


init : Flags -> ( Model, Cmd Msg )
init flags =
    let
        route =
            routeFromPath site flags.path

        site =
            { base = flags.base, name = flags.name, title = flags.title, walk3d = flags.walk3d }

        ( guests, guestsCmd ) =
            Guests.init flags.api flags.hash

        radio =
            Radio.init flags.radio
    in
    ( { api = flags.api
      , backstage = flags.backstage
      , guests = guests
      , origin = flags.origin
      , latest = Nothing
      , failing = False
      , now = Nothing
      , radio =
            if flags.archive == Nothing then
                radio

            else
                Radio.archived radio
      , announced = Nothing
      , route = route
      , zoom = 1
      , outlineZoom = 1
      , drag = Nothing
      , dragged = False
      , pinch = Nothing
      , touchStart = Nothing
      , lastTap = Nothing
      , maximized = Nothing
      , timelineVisible = Nothing
      , timelineDrag = Nothing
      , timelinePlaced = False
      , focused = Nothing
      , walked = []
      , site = site
      , archived = flags.archived
      , disqualified = flags.disqualified
      , dqDismissed = False
      , followingTip = False
      , followStepping = False
      , replay =
            case flags.archive of
                Just url ->
                    ReplayLoading url

                Nothing ->
                    NotReplay
      }
    , case flags.archive of
        Just url ->
            Cmd.batch [ fetchArchive url, setTitle (titleOf site route) ]

        Nothing ->
            Cmd.batch [ fetch flags, Task.perform Tick Time.now, setTitle (titleOf site route), Cmd.map GuestsMsg guestsCmd ]
    )



-- UPDATE


type Msg
    = Poll
    | Got (Result Http.Error LiveResponse)
    | Received LiveResponse Time.Posix
    | Tick Time.Posix
    | RadioMsg Radio.Msg
    | Navigate Route
    | PathChanged String
    | Zoom Float
    | ZoomAt Float (Maybe ( Float, Float ))
    | ZoomFrom Float Anchor
    | TouchStarted Touch
    | TouchMoved Touch
    | TouchEnded Touch
    | OutlineFor Float
    | DragStart Drag
    | DragTo Float Float
    | DragEnd
    | Focus Focused
    | GuestsMsg Guests.Msg
    | Maximize (Maybe Tile)
    | TimelineScrolled Burndown.Visible
    | TimelineJump Float
    | TimelineDragStart Float Float
    | TimelineDragTo Float
    | TimelineDragEnd
    | TimelineStep Int
    | TimelineGrabbed
    | GotArchive (Result Http.Error Archive)
    | ScrubTo Int
    | ScrubEnd
    | ReplayPlay Bool
    | ReplaySpeed Int
    | ReplayFrame Float
    | TipFollowed Bool
    | DismissDq
    | PlayToPost String
    | NoOp


{-| The Stats tab's tiles.
-}
type Tile
    = ProgressTile
    | PaceTile
    | FoodTile
    | WeatherTile
    | SunTile
    | PlanTile


{-| What's open in a little box: on the map, a McDonald's (by id) or the
posts made at one spot (by the newest's id; see postSpots); on the
timeline, the posts made at one moment (by the newest's id; see
postMoments).
-}
type Focused
    = FocusedStore String
    | FocusedPosts String
    | FocusedMoment String


update : Msg -> Model -> ( Model, Cmd Msg )
update msg model =
    case msg of
        -- The map's + or - (zoom times 2 or 1/2), within its limits:
        -- around the middle of what's in view, or the dot that's open.
        Zoom by ->
            update (ZoomAt by Nothing) model

        -- A step in or out around a point (in the window's coordinates;
        -- Nothing for the middle of the map's frame). First see where that
        -- point falls on the map's box, before the zoom changes it.
        ZoomAt by point ->
            if clamp 1 maxZoom (model.zoom * by) == model.zoom then
                ( model, Cmd.none )

            else
                ( model
                , Task.map3
                    (\frame box page ->
                        let
                            ( x, y ) =
                                case point of
                                    Just ( cx, cy ) ->
                                        ( page.viewport.x + cx, page.viewport.y + cy )

                                    Nothing ->
                                        ( frame.element.x + frame.element.width / 2, frame.element.y + frame.element.height / 2 )
                        in
                        { x = x
                        , y = y
                        , fx = (x - box.element.x) / max 1 box.element.width
                        , fy = (y - box.element.y) / max 1 box.element.height
                        }
                    )
                    (Browser.Dom.getElement mapFrameId)
                    (Browser.Dom.getElement mapBoxId)
                    Browser.Dom.getViewport
                    |> Task.attempt (Result.map (ZoomFrom by) >> Result.withDefault NoOp)
                )

        -- Two fingers down: start counting a pinch. One: maybe a tap.
        TouchStarted touch ->
            case touch.down of
                [ a, b ] ->
                    ( { model | pinch = Just (distance a b), touchStart = Nothing }, Cmd.none )

                [ ( x, y ) ] ->
                    ( { model | touchStart = Just { x = x, y = y, at = touch.at } }, Cmd.none )

                _ ->
                    ( { model | touchStart = Nothing }, Cmd.none )

        -- A pinch steps the zoom each time the fingers spread past
        -- pinchStep (or close past 1 / pinchStep) of where the last step
        -- began, around the point between them.
        TouchMoved touch ->
            case ( model.pinch, touch.down ) of
                ( Just from, [ a, b ] ) ->
                    let
                        now =
                            distance a b

                        middle =
                            ( (Tuple.first a + Tuple.first b) / 2, (Tuple.second a + Tuple.second b) / 2 )
                    in
                    if now > from * pinchStep then
                        update (ZoomAt 2 (Just middle)) { model | pinch = Just now }

                    else if now < from / pinchStep then
                        update (ZoomAt 0.5 (Just middle)) { model | pinch = Just now }

                    else
                        ( model, Cmd.none )

                _ ->
                    ( { model | touchStart = Nothing }, Cmd.none )

        -- A finger lifted: the end of a pinch, or a tap; two taps close
        -- together in time and place zoom one step in, there.
        TouchEnded touch ->
            if model.pinch /= Nothing then
                ( { model
                    | pinch =
                        if List.length touch.down == 2 then
                            model.pinch

                        else
                            Nothing
                    , lastTap = Nothing
                  }
                , Cmd.none
                )

            else
                case ( model.touchStart, touch.lifted, touch.down ) of
                    ( Just start, Just ( x, y ), [] ) ->
                        if abs (x - start.x) + abs (y - start.y) < 12 && touch.at - start.at < 300 then
                            let
                                tap =
                                    { x = x, y = y, at = touch.at }
                            in
                            case model.lastTap of
                                Just last ->
                                    if tap.at - last.at < 350 && abs (tap.x - last.x) + abs (tap.y - last.y) < 40 then
                                        update (ZoomAt 2 (Just ( x, y ))) { model | lastTap = Nothing, touchStart = Nothing }

                                    else
                                        ( { model | lastTap = Just tap, touchStart = Nothing }, Cmd.none )

                                Nothing ->
                                    ( { model | lastTap = Just tap, touchStart = Nothing }, Cmd.none )

                        else
                            ( { model | lastTap = Nothing, touchStart = Nothing }, Cmd.none )

                    _ ->
                        ( { model | touchStart = Nothing }, Cmd.none )

        -- Dragging the map with the mouse scrolls it, so what was under
        -- the pointer stays under it. (Touch scrolls it natively.)
        DragStart drag ->
            ( { model | drag = Just drag, dragged = False }, Cmd.none )

        DragTo x y ->
            case model.drag of
                Just drag ->
                    ( { model | dragged = model.dragged || abs (x - drag.x) + abs (y - drag.y) > 4 }
                    , Browser.Dom.setViewportOf mapFrameId (drag.scrollX - (x - drag.x)) (drag.scrollY - (y - drag.y))
                        |> Task.attempt (\_ -> NoOp)
                    )

                Nothing ->
                    ( model, Cmd.none )

        DragEnd ->
            ( { model | drag = Nothing }, Cmd.none )

        -- A store's dot or a post's pin clicked: focus it, or unfocus it
        -- if it was. (Not the end of a drag that happened to finish on one.)
        Focus target ->
            if model.dragged then
                ( { model | dragged = False }, Cmd.none )

            else if model.focused == Just target then
                ( { model | focused = Nothing }, Cmd.none )

            else
                ( { model | focused = Just target }, Cmd.none )

        ZoomFrom by anchor ->
            let
                zoom =
                    clamp 1 maxZoom (model.zoom * by)
            in
            if zoom == model.zoom then
                ( model, Cmd.none )

            else
                ( { model | zoom = zoom }
                , Cmd.batch
                    [ case ( replayTip model, model.focused, model.pinch == Nothing && model.lastTap == Nothing ) of
                        -- A replay zooms on the tip of the red line (or the
                        -- start, before there's one), however it's zoomed.
                        ( Just tip, _, _ ) ->
                            centreOnTip tip anchor

                        ( Nothing, Just (FocusedStore _), True ) ->
                            centreOnFocused anchor

                        ( Nothing, Just (FocusedPosts _), True ) ->
                            centreOnFocused anchor

                        _ ->
                            keepAnchor anchor

                    -- Zoom first; re-simplify the outline once that's on
                    -- screen (and only for the last of several quick clicks).
                    , Task.perform (\_ -> OutlineFor zoom) (Process.sleep 150)
                    ]
                )

        OutlineFor zoom ->
            if zoom == model.zoom then
                ( { model | outlineZoom = zoom }, Cmd.none )

            else
                ( model, Cmd.none )

        -- A tab (or the title) clicked: switch views without reloading,
        -- so the radio keeps playing.
        Navigate route ->
            ( { model | route = route, timelinePlaced = route == TimelineTab && model.latest /= Nothing }
            , Cmd.batch
                [ navigate { path = pathOf model.site route, title = titleOf model.site route }
                , if route == TimelineTab then
                    placeTimeline model

                  else
                    Cmd.none
                ]
            )

        -- Back or Forward.
        PathChanged path ->
            let
                route =
                    routeFromPath model.site path
            in
            ( { model | route = route, timelinePlaced = route == TimelineTab && model.latest /= Nothing }
            , Cmd.batch
                [ setTitle (titleOf model.site route)
                , if route == TimelineTab then
                    placeTimeline model

                  else
                    Cmd.none
                ]
            )

        NoOp ->
            ( model, Cmd.none )

        TimelineScrolled visible ->
            ( { model | timelineVisible = Just visible }, Cmd.none )

        -- A tap or drag on the day strip: centre that part of the day (it
        -- then settles on an hour).
        TimelineJump fraction ->
            ( stopReplay model
            , Browser.Dom.getViewportOf Burndown.scrollerId
                |> Task.andThen (\v -> Browser.Dom.setViewportOf Burndown.scrollerId (fraction * v.scene.width - v.viewport.width / 2) 0)
                |> Task.attempt (\_ -> NoOp)
            )

        -- Dragging the timeline with the mouse scrolls it (snapping off
        -- meanwhile); let go and it settles on the nearest hour. (Touch
        -- scrolls it natively.)
        TimelineDragStart x left ->
            ( stopReplay { model | timelineDrag = Just ( x, left ) }, Cmd.none )

        -- A finger, wheel or key on the timeline: the replay stops, so
        -- it isn't scrolled back (see followTimeline), and stays stopped.
        TimelineGrabbed ->
            ( stopReplay model, Cmd.none )

        TimelineDragTo x ->
            case model.timelineDrag of
                Just ( from, left ) ->
                    ( model, Browser.Dom.setViewportOf Burndown.scrollerId (left - (x - from)) 0 |> Task.attempt (\_ -> NoOp) )

                Nothing ->
                    ( model, Cmd.none )

        TimelineDragEnd ->
            ( { model | timelineDrag = Nothing }, Cmd.none )

        -- ← or →: to the hour before or after the one at the left edge
        -- (an hour's a third of the screen, see live.html).
        TimelineStep by ->
            ( stopReplay model
            , Browser.Dom.getViewportOf Burndown.scrollerId
                |> Task.andThen
                    (\v ->
                        let
                            hour =
                                max 1 (v.viewport.width / 3)
                        in
                        Browser.Dom.setViewportOf Burndown.scrollerId (toFloat (round (v.viewport.x / hour) + by) * hour) 0
                    )
                |> Task.attempt (\_ -> NoOp)
            )

        -- The Plan opens scrolled to the next stop (with one done above
        -- it, for context).
        Maximize tile ->
            ( { model | maximized = tile }
            , if tile == Just PlanTile then
                Task.map3
                    (\row tileEl list -> list.viewport.y + row.element.y - tileEl.element.y - 120)
                    (Browser.Dom.getElement "plan-next")
                    (Browser.Dom.getElement "stats-plan")
                    (Browser.Dom.getViewportOf "stats-plan")
                    |> Task.andThen (\y -> Browser.Dom.setViewportOf "stats-plan" 0 (max 0 y))
                    |> Task.attempt (\_ -> NoOp)

              else
                Cmd.none
            )

        RadioMsg radioMsg ->
            Radio.update radioMsg model.radio
                |> Tuple.mapBoth (\radio -> { model | radio = radio }) (Cmd.map RadioMsg)

        Poll ->
            ( model, Cmd.batch [ fetch model, Cmd.map GuestsMsg (Guests.poll model.guests) ] )

        GuestsMsg guestsMsg ->
            Guests.update guestsMsg model.guests
                |> Tuple.mapBoth (\guests -> { model | guests = guests }) (Cmd.map GuestsMsg)

        Got (Ok response) ->
            ( model, Task.perform (Received response) Time.now )

        Got (Err _) ->
            -- Keep showing the last position; the next poll retries.
            ( { model | failing = True }, Cmd.none )

        Received response at ->
            ( { model
                | latest = Just (Fetched response at)
                , failing = False
                , now = Just at
                , walked =
                    -- Snapping takes a moment: only when the path's changed.
                    if Maybe.map (.response >> .track) model.latest == Just response.track then
                        model.walked

                    else
                        walkedAlongStreets response.track
              }
            , Cmd.none
            )
                |> placeTimelineOnce
                |> announceRadio

        Tick now ->
            ( { model | now = Just now }, Cmd.none )
                |> announceRadio

        GotArchive (Ok archive) ->
            ( showAt archive.to { archive = archive, at = archive.to, playing = False, speed = defaultSpeed, autoFocus = Nothing, scrubbing = False, scrubToward = Nothing } model, Cmd.none )
                |> placeTimelineOnce

        GotArchive (Err error) ->
            case model.replay of
                ReplayLoading url ->
                    ( { model | replay = ReplayFailed url (replayProblem error) }, Cmd.none )

                _ ->
                    ( model, Cmd.none )

        -- Dragging doesn't stop playback: it holds still meanwhile (see
        -- subscriptions), and goes on from there once let go.
        ScrubTo at ->
            withReplay
                (\r ->
                    let
                        playing =
                            r.playing && r.scrubToward == Nothing
                    in
                    showAt at { r | playing = playing, scrubbing = playing, scrubToward = Nothing }
                )
                model
                |> (\m -> ( m, followTimeline m ))

        ScrubEnd ->
            ( withReplay (\r m -> { m | replay = Replaying { r | scrubbing = False } }) model, Cmd.none )

        -- Play from the start again once it's reached the end.
        ReplayPlay playing ->
            ( withReplay
                (\r ->
                    if playing && r.at >= r.archive.to then
                        showAt r.archive.from { r | playing = True, scrubToward = Nothing }

                    else
                        \m -> { m | replay = Replaying { r | playing = playing, scrubToward = Nothing } }
                )
                model
            , Cmd.none
            )

        ReplaySpeed speed ->
            ( withReplay (\r m -> { m | replay = Replaying { r | speed = speed, scrubToward = Nothing } }) model, Cmd.none )

        -- A frame while playing: on by the speed times the time since
        -- the last frame, stopping at the end (or where it's playing
        -- toward, at that speed).
        ReplayFrame delta ->
            withReplay
                (\r ->
                    case r.scrubToward of
                        Just toward ->
                            let
                                at =
                                    min toward.at (r.at + round (delta * toFloat toward.speed))

                                arrived =
                                    at >= toward.at
                            in
                            showAt at
                                { r
                                    | playing = r.playing && not arrived
                                    , scrubToward =
                                        if arrived then
                                            Nothing

                                        else
                                            r.scrubToward
                                }

                        Nothing ->
                            let
                                at =
                                    min r.archive.to (r.at + round (delta * toFloat r.speed))
                            in
                            showAt at { r | playing = r.playing && at < r.archive.to }
                )
                model
                |> autoClick
                |> (\m ->
                        let
                            ( followed, step ) =
                                followMap m
                        in
                        ( followed, Cmd.batch [ followTimeline followed, step ] )
                   )

        TipFollowed moving ->
            ( { model | followingTip = moving, followStepping = False }, Cmd.none )

        DismissDq ->
            ( { model | dqDismissed = True }, Cmd.none )

        -- A link to a post the replay hasn't reached yet: to the blog,
        -- then play on from here, quickly, to a minute after the post was
        -- written, so it arrives at the top.
        PlayToPost id ->
            case model.replay of
                Replaying r ->
                    case List.filter (\( _, post ) -> post.id == id) r.archive.posts of
                        ( receivedAt, post ) :: _ ->
                            let
                                target =
                                    min r.archive.to (max receivedAt (post.ts + 60000))

                                ( onBlog, cmd ) =
                                    update (Navigate BlogTab) model
                            in
                            if r.at >= target then
                                ( onBlog, cmd )

                            else
                                ( { onBlog
                                    | replay =
                                        Replaying
                                            { r
                                                | playing = True
                                                , scrubbing = False
                                                , scrubToward = Just { at = target, speed = max 1 ((target - r.at) // playToPostMs) }
                                            }
                                  }
                                , cmd
                                )

                        [] ->
                            ( model, Cmd.none )

                _ ->
                    ( model, Cmd.none )


{-| The first data on the Timeline tab: scroll it to now.
-}
placeTimelineOnce : ( Model, Cmd Msg ) -> ( Model, Cmd Msg )
placeTimelineOnce ( model, cmd ) =
    if model.route == TimelineTab && not model.timelinePlaced then
        ( { model | timelinePlaced = True }, Cmd.batch [ cmd, placeTimeline model ] )

    else
        ( model, cmd )


{-| What's on McTrot radio now, by the server's clock.
-}
radioNow : Model -> Maybe Radio.NowPlaying
radioNow model =
    Maybe.map2 Radio.nowPlaying (serverNow model) (Maybe.andThen (.response >> .radio) model.latest)


{-| Tell the phone's lock screen when what's on changes.
-}
announceRadio : ( Model, Cmd Msg ) -> ( Model, Cmd Msg )
announceRadio ( model, cmd ) =
    case ( model.replay, radioNow model ) of
        ( Replaying _, _ ) ->
            ( model, cmd )

        ( _, playingNow ) ->
            announceRadioLive playingNow ( model, cmd )


announceRadioLive : Maybe Radio.NowPlaying -> ( Model, Cmd Msg ) -> ( Model, Cmd Msg )
announceRadioLive playingNow ( model, cmd ) =
    case playingNow of
        Just playing ->
            if model.announced == Just playing then
                ( model, cmd )

            else
                ( { model | announced = Just playing }, Cmd.batch [ cmd, Radio.announce playing ] )

        Nothing ->
            ( model, cmd )


{-| The path walked, in map coordinates, redrawn along the streets (see
SnapToStreets), stretch by stretch (the server splits it where GPS was
lost).
-}
walkedAlongStreets : List (List ( Float, Float )) -> List (List ( Float, Float ))
walkedAlongStreets =
    List.map (List.map (\( lat, lon ) -> Projection.toMap { lat = lat, lon = lon }) >> SnapToStreets.snap streets)


{-| The streets between McDonald's, as a network to snap the path walked to.
-}
streets : SnapToStreets.Network
streets =
    SnapToStreets.fromPath LiveMapData.networkPath


{-| Backstage, with my session cookie (Http.riskyRequest: "with
credentials"); the public's requests never carry one.
-}
fetch : { a | api : String, backstage : Bool } -> Cmd Msg
fetch { api, backstage } =
    (if backstage then
        Http.riskyRequest

     else
        Http.request
    )
        { method = "GET"
        , headers = []
        , url = api ++ "/live"
        , body = Http.emptyBody
        , expect = Http.expectJson Got liveDecoder
        , timeout = Nothing
        , tracker = Nothing
        }


subscriptions : Model -> Sub Msg
subscriptions model =
    Sub.batch
        [ Sub.map RadioMsg (Radio.subscriptions model.radio)
        , pathChanged PathChanged
        , case model.replay of
            NotReplay ->
                Sub.batch
                    [ -- Overland sends every 30 s, so polling faster shows nothing new.
                      Time.every 15000 (\_ -> Poll)
                    , Time.every 1000 Tick
                    ]

            Replaying { playing, scrubbing } ->
                Sub.batch
                    [ if playing && not scrubbing then
                        Browser.Events.onAnimationFrameDelta ReplayFrame

                      else
                        Sub.none
                    , Browser.Events.onKeyDown (spaceBar (ReplayPlay (not playing)))
                    ]

            _ ->
                Sub.none
        , case model.timelineDrag of
            Just _ ->
                Sub.batch
                    [ Browser.Events.onMouseMove (Decode.map TimelineDragTo (Decode.field "clientX" Decode.float))
                    , Browser.Events.onMouseUp (Decode.succeed TimelineDragEnd)
                    ]

            Nothing ->
                Sub.none
        , if model.drag == Nothing then
            Sub.none

          else
            Sub.batch
                [ Browser.Events.onMouseMove (Decode.map2 DragTo (Decode.field "clientX" Decode.float) (Decode.field "clientY" Decode.float))
                , Browser.Events.onMouseUp (Decode.succeed DragEnd)
                ]
        ]



-- VIEW


view : Model -> Html Msg
view model =
    case model.replay of
        NotReplay ->
            viewApp model

        _ ->
            -- The scrubber and its notes sit over the page, apart from it
            -- (live.html, .replay): they're the archive's, not /live's.
            Html.div
                [ Attr.class "replay-shell"
                , Attr.classList
                    [ ( "replay-following"
                      , case model.replay of
                            Replaying r ->
                                r.playing

                            _ ->
                                False
                      )
                    ]
                ]
                [ viewScrubber model.archived model.replay
                , viewApp model
                , -- Pinned over the bottom of the page, stacked so they
                  -- never overlap (live.html, .replay-notes).
                  Html.div [ Attr.class "replay-notes" ]
                    [ viewDisqualified model
                    , if Radio.isOn model.radio then
                        Html.p [ Attr.class "replay-note replay-radio-note", Attr.attribute "role" "status" ]
                            [ Html.text "Archive: the radio’s audio isn’t kept, so nothing plays. Shown is what was on." ]

                      else
                        Html.text ""
                    ]
                ]


{-| A disqualified attempt's note, at the bottom right (live.html,
.replay-dq-note): what happened, and the rule it broke, linked to that rule's
section. Closable.
-}
viewDisqualified : Model -> Html Msg
viewDisqualified model =
    case ( model.disqualified, model.dqDismissed ) of
        ( Just dq, False ) ->
            Html.div [ Attr.class "replay-note replay-dq-note", Attr.attribute "role" "note" ]
                [ Html.p []
                    (Html.strong [] [ Html.text "Disqualified. " ]
                        :: List.map
                            (\piece ->
                                case ( piece.post, piece.href ) of
                                    ( Just id, _ ) ->
                                        viewPostLink model id piece.text

                                    ( Nothing, Just href ) ->
                                        Html.a [ Attr.href href ] [ Html.text piece.text ]

                                    ( Nothing, Nothing ) ->
                                        Html.text piece.text
                            )
                            dq.reason
                        ++ [ Html.text " "
                           , Html.a [ Attr.href "/rules#every-mcdonalds" ] [ Html.text dq.rule ]
                           , Html.text "."
                           ]
                    )
                , Html.button
                    [ Attr.type_ "button"
                    , Attr.class "replay-dq-close"
                    , Events.onClick DismissDq
                    , Attr.attribute "aria-label" "Close"
                    ]
                    [ Html.text "×" ]
                ]

        _ ->
            Html.text ""


{-| A link to one post on the blog (…/blog#post-<id>). If the replay
hasn't reached the post yet, a plain click plays on to it instead (see
PlayToPost); otherwise, and for a click to open it elsewhere, it's an
ordinary link, and the page scrolls to the post.
-}
viewPostLink : Model -> String -> String -> Html Msg
viewPostLink model id label =
    let
        notYet =
            case model.replay of
                Replaying r ->
                    List.any (\( receivedAt, post ) -> post.id == id && receivedAt > r.at) r.archive.posts

                _ ->
                    False
    in
    Html.a
        (Attr.href (pathOf model.site BlogTab ++ "#post-" ++ id)
            :: (if notYet then
                    [ Events.preventDefaultOn "click" (plainClick (PlayToPost id)) ]

                else
                    []
               )
        )
        [ Html.text label ]


{-| How long, in the viewer's time, playing on to a post takes (see
PlayToPost).
-}
playToPostMs : Int
playToPostMs =
    833


viewApp : Model -> Html Msg
viewApp model =
    Html.div [ Attr.class ("app page-" ++ routeName model.route) ]
        [ -- The title row and the view switcher stay at the top as the page
          -- scrolls, and the radio at the bottom (live.html, .app-top and
          -- .radio).
          Html.div [ Attr.class "app-top" ] [ viewHeader model, viewTabs model.site model.route ]
        , Html.main_ [ Attr.id "main", Attr.class ("app-main tab-" ++ routeName model.route) ]
            (case model.route of
                Overview ->
                    viewOverview model

                MapTab ->
                    viewMapTab model

                BlogTab ->
                    viewBlogTab model

                TimelineTab ->
                    viewTimelineTab model

                StatsTab ->
                    viewStatsTab model
            )
        , Html.map RadioMsg (Radio.view (serverNow model) (radioNow model) model.radio)
        ]


{-| The attempt's name, back to the overview, and "Sign out" at the right
while a guest is signed in.
-}
viewHeader : Model -> Html Msg
viewHeader model =
    Html.header [ Attr.class "app-header" ]
        [ Html.h1 [ Attr.class "app-title" ] [ link model.site Overview [] (kerned model.site.name) ]
        , Html.map GuestsMsg (Guests.viewSignOut model.guests)
        ]


{-| Text with each "McTrot" kerned: the T pulled in toward the c (.kern-fix
in style.css), as in the site's wordmark.
-}
kerned : String -> List (Html msg)
kerned text =
    String.split "McTrot" text
        |> List.map Html.text
        |> List.intersperse (Html.span [] [ Html.text "Mc", Html.span [ Attr.class "kern-fix" ] [ Html.text "Trot" ] ])


{-| The views, as a row of square segments: links, so each has its own
address, with the current one marked. The last, 3D, is another page.
-}
viewTabs : Site -> Route -> Html Msg
viewTabs site current =
    Html.nav [ Attr.class "app-tabs", Attr.attribute "aria-label" "Views" ]
        [ Html.ul []
            (List.map
                (\( route, label, href ) ->
                    Html.li []
                        [ link site route
                            (if route == current then
                                [ Attr.attribute "aria-current" "page" ]

                             else
                                []
                            )
                            [ Html.text label ]
                        ]
                )
                tabs
                ++ (if site.walk3d then
                        [ Html.li [] [ Html.a [ Attr.href (site.base ++ "/3d") ] [ Html.text "3D" ] ] ]

                    else
                        []
                   )
            )
        ]


{-| A link to one of the views: a real link (it can be opened in a new
tab, copied, bookmarked), but a plain click switches views in place.
-}
link : Site -> Route -> List (Html.Attribute Msg) -> List (Html Msg) -> Html Msg
link site route attributes children =
    Html.a
        (Attr.href (pathOf site route)
            :: Events.preventDefaultOn "click" (plainClick (Navigate route))
            :: attributes
        )
        children


{-| A left click without Cmd, Ctrl, Shift or Alt: handled here. Anything
else (open in a new tab, say) is left to the browser.
-}
plainClick : msg -> Decoder ( msg, Bool )
plainClick msg =
    Decode.map5
        (\button ctrl meta shift alt ->
            if button == 0 && not (ctrl || meta || shift || alt) then
                Decode.succeed ( msg, True )

            else
                Decode.fail "not a plain click"
        )
        (Decode.field "button" Decode.int)
        (Decode.field "ctrlKey" Decode.bool)
        (Decode.field "metaKey" Decode.bool)
        (Decode.field "shiftKey" Decode.bool)
        (Decode.field "altKey" Decode.bool)
        |> Decode.andThen identity


{-| Plain /live: one paragraph, what McTrot is and where the walk stands
(src/Status.elm), and nothing below it.
-}
viewOverview : Model -> List (Html Msg)
viewOverview model =
    [ Html.div [ Attr.class "live" ]
        [ Html.p [ Attr.class "live-paragraph" ]
            [ Html.text
                (case ( Maybe.map .response model.latest, serverNow model ) of
                    ( Just response, Just now ) ->
                        Status.paragraph (statusInput now model response)
                            ++ (if model.failing then
                                    " Can’t reach the recorder; retrying."

                                else
                                    ""
                               )

                    _ ->
                        status model
                )
            ]
        ]
    ]


{-| What the overview's paragraph is made from.
-}
statusInput : Int -> Model -> LiveResponse -> Status.Input {}
statusInput now model response =
    { now = now
    , stores = List.length response.stores
    , start =
        List.head response.stores
            |> Maybe.andThen (\first -> Maybe.map (\at -> { at = at, address = first.address }) (plannedStart response))
    , visits =
        response.stores
            |> List.filterMap
                (\store ->
                    visitTo store.id response.visits
                        |> Maybe.map (\v -> { planned = store.arrive, at = v.arrivedAt, done = v.tapTs, skipped = List.member store.id (skippedIds response) })
                )
    , weather =
        response.weather
            |> Maybe.map
                (\w ->
                    { summary = w.summary
                    , temperatureF = w.temperatureF
                    , feelsLikeF = w.feelsLikeF
                    , windMph = w.windMph
                    , gustMph = w.gustMph
                    , windFrom = w.windFrom
                    }
                )
    , sun = Just response.sun
    , latestPost =
        List.head response.posts
            |> Maybe.map
                (\post ->
                    { at = post.ts
                    , kind =
                        case post.content of
                            Text text ->
                                Status.TextPost text

                            Photo _ _ ->
                                Status.PhotoPost

                            Video _ _ ->
                                Status.VideoPost

                            Pair _ ->
                                Status.VideoPost

                            Voice _ ->
                                Status.VoicePost
                    }
                )
    , radio = radioNow model |> Maybe.map (\{ title, artist } -> { title = title, artist = artist })
    }


{-| The map's chip: "9:16 PM · 14 min ago", or how the connection's going.
-}
positionChip : Model -> String
positionChip model =
    case ( model.replay, serverNow model ) of
        ( Replaying _, Just now ) ->
            if now < replayStart then
                "Starting in " ++ startingIn (replayStart - now)

            else
                positionChipLive model

        _ ->
            positionChipLive model


{-| When the walk started (5:05 AM, Nov 21, 2026): before it, the
replay's map chip counts down to it instead of showing the position.
-}
replayStart : Int
replayStart =
    1795255500000


{-| "5 hours" (whole hours, rounded down) from an hour out, then "12
minutes" (rounded up, so it never says 0).
-}
startingIn : Int -> String
startingIn ms =
    let
        minutes =
            ceiling (toFloat ms / 60000)

        plural n word =
            String.fromInt n
                ++ " "
                ++ word
                ++ (if n == 1 then
                        ""

                    else
                        "s"
                   )
    in
    if minutes >= 60 then
        plural (minutes // 60) "hour"

    else
        plural minutes "minute"


positionChipLive : Model -> String
positionChipLive model =
    case ( Maybe.andThen (.response >> .position) model.latest, serverNow model ) of
        ( Just position, Just now ) ->
            NewYorkTime.clock position.ts
                ++ " · "
                ++ duration (now - position.ts)
                ++ " ago"
                ++ (if model.failing then
                        " · offline"

                    else
                        ""
                   )

        _ ->
            status model


{-| The map, filling the space between the tabs and the radio,
mapTabStretch times as wide as Manhattan's true proportions (see viewMap),
less as it's zoomed in (see stretchAt), and zoomable: + and - at its top
right, a pinch, or a double-tap; then drag or scroll to look around. The
last position floats at its top left.
-}
viewMapTab : Model -> List (Html Msg)
viewMapTab model =
    [ Html.p [ Attr.class "live-map-chip", Attr.attribute "aria-live" "polite" ] [ Html.text (positionChip model) ]
    , viewMap (Just { stretch = stretchAt model.zoom, zoom = model.zoom, outlineZoom = model.outlineZoom, dragging = model.drag /= Nothing }) model.focused model.walked (serverNow model) (Maybe.map .response model.latest)
    ]


{-| Manhattan's outline, as simple as this zoom allows: a handful of
points all the way out (zoom 1, level 100), every point all the way in
(maxZoom, level 0), evenly between on the same log scale as the zoom
steps. Ranked once (src/Simplify.elm).
-}
boroughAt : Float -> String
boroughAt zoom =
    (Simplify.atLevel (100 * (1 - logBase 2 zoom / logBase 2 maxZoom)) boroughRanked).d


{-| Lazy, so the path is only rebuilt when the zoom changes, not on every
redraw (a drag redraws many times a second).
-}
viewBorough : Float -> Svg msg
viewBorough zoom =
    Svg.path [ SvgAttr.class "live-borough", SvgAttr.d (boroughAt zoom) ] []


boroughRanked : Simplify.Ranked
boroughRanked =
    Simplify.rank LiveMapData.boroughPath


maxZoom : Float
maxZoom =
    16


mapFrameId : String
mapFrameId =
    "live-map-frame"


{-| After a zoom, scroll the map so the same place on it is back under the
anchor point (the middle of the frame, or the fingers). Measured on the
box itself, so the margin around it when zoomed in and its stretch, which
eases with each step, both take care of themselves. (Browser.Dom measures
once the page is drawn at the new size.)
-}
keepAnchor : Anchor -> Cmd Msg
keepAnchor anchor =
    keepAnchorTask anchor |> Task.attempt (\_ -> NoOp)


keepAnchorTask : Anchor -> Task.Task Browser.Dom.Error ()
keepAnchorTask anchor =
    Task.map2 Tuple.pair (Browser.Dom.getElement mapBoxId) (Browser.Dom.getViewportOf mapFrameId)
        |> Task.andThen
            (\( box, frame ) ->
                Browser.Dom.setViewportOf mapFrameId
                    (frame.viewport.x + box.element.x + anchor.fx * box.element.width - anchor.x)
                    (frame.viewport.y + box.element.y + anchor.fy * box.element.height - anchor.y)
            )


{-| How far two fingers must spread (or close, by its inverse) to step the
zoom: a guess, to tune on a phone.
-}
pinchStep : Float
pinchStep =
    1.5


distance : ( Float, Float ) -> ( Float, Float ) -> Float
distance ( x1, y1 ) ( x2, y2 ) =
    sqrt ((x1 - x2) ^ 2 + (y1 - y2) ^ 2)


{-| A touch event: the fingers down, the one lifted (touchend), and when.
-}
touchDecoder : Decoder Touch
touchDecoder =
    let
        point =
            Decode.map2 Tuple.pair (Decode.field "clientX" Decode.float) (Decode.field "clientY" Decode.float)

        list field =
            Decode.field field (Decode.field "length" Decode.int)
                |> Decode.andThen
                    (\n ->
                        List.range 0 (min 2 n - 1)
                            |> List.map (\i -> Decode.field field (Decode.field (String.fromInt i) point))
                            |> List.foldr (Decode.map2 (::)) (Decode.succeed [])
                    )
    in
    Decode.map3 Touch
        (list "touches")
        (list "changedTouches" |> Decode.map List.head)
        (Decode.field "timeStamp" Decode.float)


mapBoxId : String
mapBoxId =
    "live-map-box"


{-| After a zoom with a dot selected on the map (a McDonald's or a post's),
scroll so that dot's in the middle of the view; if it can't be found, keep
the anchor in place (keepAnchor).
-}
centreOnFocused : Anchor -> Cmd Msg
centreOnFocused before =
    Task.map3
        (\frame dot after ->
            { x = after.viewport.x + (dot.element.x + dot.element.width / 2 - frame.element.x) - after.viewport.width / 2
            , y = after.viewport.y + (dot.element.y + dot.element.height / 2 - frame.element.y) - after.viewport.height / 2
            }
        )
        (Browser.Dom.getElement mapFrameId)
        (Browser.Dom.getElement focusedDotId)
        (Browser.Dom.getViewportOf mapFrameId)
        |> Task.andThen (\{ x, y } -> Browser.Dom.setViewportOf mapFrameId x y)
        |> Task.onError (\_ -> keepAnchorTask before)
        |> Task.attempt (\_ -> NoOp)


{-| The tip of the red line on the map, in map coordinates, in a replay:
where the path walked ends, or the first McDonald's (the start) before
there's a path. Nothing live, or without a plan.
-}
replayTip : Model -> Maybe ( Float, Float )
replayTip model =
    case model.replay of
        Replaying _ ->
            case List.reverse model.walked |> List.head |> Maybe.andThen (List.reverse >> List.head) of
                Just tip ->
                    Just tip

                Nothing ->
                    Maybe.andThen (.response >> .stores >> List.head) model.latest
                        |> Maybe.map mapPoint

        _ ->
            Nothing


{-| Where a map point falls across the map's box, 0 to 1 each way.
-}
boxFraction : ( Float, Float ) -> Maybe ( Float, Float )
boxFraction ( x, y ) =
    case stretchBox of
        [ minX, minY, width, height ] ->
            Just ( (x - minX) / width, (y - minY) / height )

        _ ->
            Nothing


{-| How far a map point is from the middle of the map's frame, on screen
(px, right and down), and the frame's scroll and size.
-}
offFrameMiddle : ( Float, Float ) -> Task.Task Browser.Dom.Error { dx : Float, dy : Float, x : Float, y : Float, width : Float, height : Float }
offFrameMiddle point =
    case boxFraction point of
        Just ( fx, fy ) ->
            Task.map3
                (\frame box v ->
                    { dx = box.element.x + fx * box.element.width - frame.element.x - v.viewport.width / 2
                    , dy = box.element.y + fy * box.element.height - frame.element.y - v.viewport.height / 2
                    , x = v.viewport.x
                    , y = v.viewport.y
                    , width = v.viewport.width
                    , height = v.viewport.height
                    }
                )
                (Browser.Dom.getElement mapFrameId)
                (Browser.Dom.getElement mapBoxId)
                (Browser.Dom.getViewportOf mapFrameId)

        Nothing ->
            Task.fail (Browser.Dom.NotFound mapBoxId)


{-| After a zoom in a replay: the tip in the middle of the map's frame.
-}
centreOnTip : ( Float, Float ) -> Anchor -> Cmd Msg
centreOnTip tip before =
    offFrameMiddle tip
        |> Task.andThen (\o -> Browser.Dom.setViewportOf mapFrameId (o.x + o.dx) (o.y + o.dy))
        |> Task.onError (\_ -> keepAnchorTask before)
        |> Task.attempt (\_ -> NoOp)


{-| While a replay plays on the zoomed-in map, keep the tip of the red line
in view loosely: nothing while it's within followSlack of the middle;
past that, glide back a little each step (followEase of the way) until
it's within followSettle, then rest. Not while the map's being dragged.
-}
followMap : Model -> ( Model, Cmd Msg )
followMap model =
    case ( model.replay, model.route, replayTip model ) of
        ( Replaying r, MapTab, Just tip ) ->
            if r.playing && model.zoom > 1 && model.drag == Nothing && not model.followStepping then
                ( { model | followStepping = True }, followTip model.followingTip tip )

            else
                ( model, Cmd.none )

        _ ->
            ( model, Cmd.none )


followTip : Bool -> ( Float, Float ) -> Cmd Msg
followTip following tip =
    offFrameMiddle tip
        |> Task.andThen
            (\o ->
                let
                    far =
                        abs o.dx > o.width * followSlack || abs o.dy > o.height * followSlack

                    settled =
                        abs o.dx < o.width * followSettle && abs o.dy < o.height * followSettle
                in
                if (following || far) && not settled then
                    let
                        -- A long way back still glides: no step past
                        -- followMaxStep of the frame.
                        step d size =
                            clamp (-size * followMaxStep) (size * followMaxStep) (d * followEase)
                    in
                    Browser.Dom.setViewportOf mapFrameId (o.x + step o.dx o.width) (o.y + step o.dy o.height)
                        |> Task.map (\_ -> True)

                else
                    Task.succeed False
            )
        |> Task.attempt (Result.withDefault False >> TipFollowed)


{-| The map follows once the tip's this far from the middle (a fraction
of the frame's width or height), eases this much of the way each step (a
step takes a few frames), and rests once it's this close.
-}
followSlack : Float
followSlack =
    0.25


followEase : Float
followEase =
    0.2


followSettle : Float
followSettle =
    0.04


followMaxStep : Float
followMaxStep =
    0.06


{-| The id of the selected dot on the map, for centreOnFocused.
-}
focusedDotId : String
focusedDotId =
    "live-map-focused-dot"


viewZoomButtons : Float -> Html Msg
viewZoomButtons zoom =
    Html.div [ Attr.class "live-map-zoom" ]
        [ Html.button
            [ Attr.type_ "button"
            , Events.onClick (Zoom 2)
            , Attr.disabled (zoom >= maxZoom)
            , Attr.attribute "aria-label" "Zoom in"
            ]
            [ Icon.view Icon.Plus ]
        , Html.button
            [ Attr.type_ "button"
            , Events.onClick (Zoom 0.5)
            , Attr.disabled (zoom <= 1)
            , Attr.attribute "aria-label" "Zoom out"
            ]
            [ Icon.view Icon.Minus ]
        ]


{-| How much wider than true the Map tab's map is when zoomed all the way
out: picked by eye with a slider.
-}
mapTabStretch : Float
mapTabStretch =
    3.6


{-| The Map tab's stretch at a zoom: mapTabStretch all the way out, easing
by the same factor each step in, to 1 (true proportions) all the way in, at
maxZoom. Roughly 3.6, 2.6, 1.9, 1.4, 1.
-}
stretchAt : Float -> Float
stretchAt zoom =
    mapTabStretch ^ (1 - logBase 2 zoom / logBase 2 maxZoom)


{-| The posts, newest first, scrolling down the page. (When the walk
starts is the overview's to say.)
-}
viewBlogTab : Model -> List (Html Msg)
viewBlogTab model =
    case Maybe.map .response model.latest of
        Just response ->
            if List.isEmpty response.posts then
                [ Html.p [ Attr.class "tab-empty" ] [ Html.text "No posts yet." ] ]

            else
                [ viewPosts model ]

        Nothing ->
            [ Html.p [ Attr.class "tab-empty" ] [ Html.text (status model) ] ]


{-| When the walk is planned to start: the plan's first arrival (Nothing
in a hand-written plan without times).
-}
plannedStart : LiveResponse -> Maybe Int
plannedStart response =
    List.filterMap .arrive response.stores |> List.minimum


{-| A burndown chart of the McDonald's still to visit, plan against
actual, scrolling sideways an hour at a time, with the posts as dots on the
red line and the whole day small underneath (see Burndown).
-}
viewTimelineTab : Model -> List (Html Msg)
viewTimelineTab model =
    case ( Maybe.map .response model.latest, serverNow model ) of
        ( Just response, Just now ) ->
            [ Burndown.view
                { scrolled = TimelineScrolled
                , jump = TimelineJump
                , dragStart = TimelineDragStart
                , step = TimelineStep
                , grabbed = TimelineGrabbed
                , visible = model.timelineVisible
                , dragging = model.timelineDrag /= Nothing
                }
                { items =
                    postMoments (onWalkDay response.stores) response.posts
                        |> List.filterMap
                            (\posts ->
                                case posts of
                                    newest :: _ ->
                                        Just
                                            { at = onWalkDay response.stores newest.ts
                                            , draw =
                                                \at ->
                                                    let
                                                        target =
                                                            FocusedMoment (momentId posts)
                                                    in
                                                    Html.div []
                                                        [ postDot model.focused target posts []
                                                        , if model.focused == Just target then
                                                            postsBox (Just now)
                                                                target
                                                                posts
                                                                [ ( "live-focus-left", opensLeft model.timelineVisible at.x )
                                                                , ( "live-focus-below", at.y < 0.35 )
                                                                , ( "live-focus-above", at.y > 0.65 )
                                                                ]
                                                                []

                                                          else
                                                            Html.text ""
                                                        ]
                                            }

                                    [] ->
                                        Nothing
                            )
                , key = "Posts"
                }
                (burndownInput model now response)
            ]

        _ ->
            [ Html.p [ Attr.class "tab-empty" ] [ Html.text (status model) ] ]


{-| Whether a post's box on the timeline opens to the left of its dot
(`across`: how far across the whole day it is, 0 to 1): when there's
room for it between the dot and the left edge of what's on screen. Before
the timeline has said what's on screen, past the middle of the day.
-}
opensLeft : Maybe Burndown.Visible -> Float -> Bool
opensLeft visible across =
    case visible of
        Just { left, scene } ->
            across * scene - left >= postBoxWidth + 14 + 8

        Nothing ->
            across > 0.55


{-| A post box's width beside a dot (live.html, .live-focus-posts), px.
-}
postBoxWidth : Float
postBoxWidth =
    240


burndownInput : Model -> Int -> LiveResponse -> Burndown.Input
burndownInput model now response =
    { plan = List.filterMap .arrive response.stores
    , planEnd =
        List.filterMap .depart response.stores
            ++ List.filterMap .arrive response.stores
            |> List.maximum
            |> Maybe.withDefault 0
    , visits = visitedStores response |> List.map (Tuple.second >> .tapTs)
    , total = List.length response.stores
    , now = now

    -- A replay's timeline ends where the event does.
    , until =
        case model.replay of
            Replaying r ->
                Just r.archive.to

            _ ->
                Nothing
    }


{-| While the replay plays (or is scrubbed while playing), keep the tip of
the red line in the middle of the timeline. Its scroll snapping is off
meanwhile (live.html, .replay-following), or it'd pull back to the hour.
-}
followTimeline : Model -> Cmd Msg
followTimeline model =
    case ( model.replay, model.route ) of
        ( Replaying r, TimelineTab ) ->
            if r.playing then
                timelineTo 0.5 model

            else
                Cmd.none

        _ ->
            Cmd.none


{-| Scroll the timeline so now is this far across it (0 to 1).
-}
timelineTo : Float -> Model -> Cmd Msg
timelineTo across model =
    case ( Maybe.map .response model.latest, serverNow model ) of
        ( Just response, Just now ) ->
            case Burndown.track (burndownInput model now response) of
                Just ( start, end ) ->
                    let
                        fraction =
                            clamp 0 1 (toFloat (now - start) / toFloat (max 1 (end - start)))
                    in
                    Browser.Dom.getViewportOf Burndown.scrollerId
                        |> Task.andThen (\v -> Browser.Dom.setViewportOf Burndown.scrollerId (fraction * v.scene.width - v.viewport.width * across) 0)
                        |> Task.attempt (\_ -> NoOp)

                Nothing ->
                    Cmd.none

        _ ->
            Cmd.none


{-| Scroll the timeline so now is a third of the way in from the left (it
then settles on an hour).
-}
placeTimeline : Model -> Cmd Msg
placeTimeline model =
    case ( Maybe.map .response model.latest, serverNow model ) of
        ( Just response, Just now ) ->
            case Burndown.track (burndownInput model now response) of
                Just ( start, end ) ->
                    let
                        fraction =
                            clamp 0 1 (toFloat (now - start) / toFloat (max 1 (end - start)))
                    in
                    -- Then report what's on screen, for the day strip (there's
                    -- no scroll event if it was already there).
                    Browser.Dom.getViewportOf Burndown.scrollerId
                        |> Task.andThen (\v -> Browser.Dom.setViewportOf Burndown.scrollerId (fraction * v.scene.width - v.viewport.width / 3) 0)
                        |> Task.andThen (\_ -> Browser.Dom.getViewportOf Burndown.scrollerId)
                        |> Task.attempt
                            (Result.map (\v -> TimelineScrolled { left = v.viewport.x, width = v.viewport.width, scene = v.scene.width })
                                >> Result.withDefault NoOp
                            )

                Nothing ->
                    Cmd.none

        _ ->
            Cmd.none


{-| Stats: tiles filling the screen, like windows (website/LIVE-DESIGN.md).
Tapping one, or its maximize button, makes it fill the screen; its restore
button puts it back. Only a maximized tile scrolls.
-}
viewStatsTab : Model -> List (Html Msg)
viewStatsTab model =
    case ( Maybe.map .response model.latest, serverNow model ) of
        ( Just response, Just now ) ->
            let
                tiles =
                    [ ( ProgressTile, "Progress", viewProgressTile response )
                    , ( PaceTile, "Pace", viewPaceTile response )
                    ]
                        ++ (if hasFood then
                                [ ( FoodTile, "Food", viewFoodTile response ) ]

                            else
                                []
                           )
                        ++ [ ( WeatherTile, "Weather", viewWeatherTile now response )
                           , ( SunTile, "Sun", viewSunTile now response )
                           , ( PlanTile, "Plan", viewPlanTile response )
                           ]

                -- No tile without a receipt, as on November 21, 2026.
                hasFood =
                    List.any (\( _, visit ) -> visit.food /= Nothing) (visitedStores response)

                shown =
                    case model.maximized of
                        Just open ->
                            List.filter (\( tile, _, _ ) -> tile == open) tiles

                        Nothing ->
                            tiles
            in
            [ Html.div [ Attr.class "stats-tiles", Attr.classList [ ( "stats-maximized", model.maximized /= Nothing ), ( "stats-with-food", hasFood ) ] ]
                (List.map (viewTile model.maximized) shown)
            ]

        _ ->
            [ Html.p [ Attr.class "tab-empty" ] [ Html.text (status model) ] ]


{-| A tile: its label and maximize (or restore) button, then its content,
small or full.
-}
viewTile : Maybe Tile -> ( Tile, String, Bool -> List (Html Msg) ) -> Html Msg
viewTile maximized ( tile, label, content ) =
    let
        big =
            maximized == Just tile
    in
    Html.section
        ([ Attr.class ("stats-tile stats-tile-" ++ String.toLower label), Attr.id ("stats-" ++ String.toLower label) ]
            ++ (if big then
                    []

                else
                    [ Events.onClick (Maximize (Just tile)) ]
               )
        )
        (Html.header [ Attr.class "stats-tile-head" ]
            [ Html.h2 [ Attr.class "t-heading" ] [ Html.text label ]
            , Html.button
                [ Attr.class "stats-tile-toggle"
                , Attr.type_ "button"
                , Attr.attribute "aria-label"
                    (if big then
                        "Back to all stats"

                     else
                        "Show " ++ label ++ " full screen"
                    )
                , Events.stopPropagationOn "click"
                    (Decode.succeed
                        ( Maximize
                            (if big then
                                Nothing

                             else
                                Just tile
                            )
                        , True
                        )
                    )
                ]
                [ Icon.view
                    (if big then
                        Icon.Minimize

                     else
                        Icon.Maximize
                    )
                ]
            ]
            :: content big
        )


{-| Visited out of how many.
-}
viewProgressTile : LiveResponse -> Bool -> List (Html Msg)
viewProgressTile response _ =
    let
        visited =
            List.length (visitedStores response)

        total =
            List.length response.stores
    in
    [ Html.p [ Attr.class "stats-big t-display" ] [ Html.text (String.fromInt visited ++ " / " ++ String.fromInt total) ]
    , Html.p [ Attr.class "t-helper" ] [ Html.text (String.fromInt (total - visited) ++ " to go") ]
    ]


{-| Ahead or behind plan at the latest McDonald's: planned arrival against
when I got there.
-}
viewPaceTile : LiveResponse -> Bool -> List (Html Msg)
viewPaceTile response _ =
    case visitedStores response |> List.map (Tuple.mapSecond .arrivedAt) |> List.sortBy Tuple.second |> List.reverse |> List.head of
        Just ( store, at ) ->
            case store.arrive of
                Just planned ->
                    let
                        minutes =
                            round (toFloat (planned - at) / 60000)
                    in
                    [ Html.p [ Attr.class "stats-big t-display" ]
                        [ Html.text
                            (if minutes > 0 then
                                "+" ++ String.fromInt minutes ++ " min"

                             else if minutes < 0 then
                                "−" ++ String.fromInt -minutes ++ " min"

                             else
                                "0 min"
                            )
                        ]
                    , Html.p [ Attr.class "t-helper" ]
                        [ Html.text
                            (if minutes > 0 then
                                "ahead of plan"

                             else if minutes < 0 then
                                "behind plan"

                             else
                                "on plan"
                            )
                        ]
                    ]

                Nothing ->
                    [ Html.p [ Attr.class "stats-big t-display" ] [ Html.text "—" ], Html.p [ Attr.class "t-helper" ] [ Html.text "no planned times" ] ]

        Nothing ->
            [ Html.p [ Attr.class "stats-big t-display" ] [ Html.text "—" ]
            , Html.p [ Attr.class "t-helper" ]
                [ Html.text (plannedStart response |> Maybe.map (\start -> "starts " ++ NewYorkTime.clock start) |> Maybe.withDefault "not started") ]
            ]


{-| What I've eaten, added up; full screen, a table with a row for each item
in the order eaten, and the totals at the bottom. "?" is an item whose
nutrition isn't known.
-}
viewFoodTile : LiveResponse -> Bool -> List (Html Msg)
viewFoodTile response big =
    let
        visits =
            visitedStores response
                |> List.map Tuple.second
                |> List.filter (\visit -> not (isSkipped visit))
                |> List.sortBy .tapTs

        isSkipped visit =
            case visit.match of
                Skipped _ ->
                    True

                _ ->
                    False

        items =
            List.concatMap (.food >> Maybe.withDefault []) visits

        total =
            Food.total items

        columns =
            [ ( "Calories", "", .calories )
            , ( "Carbs", " g", .carbsG )
            , ( "Fat", " g", .fatG )
            , ( "Protein", " g", .proteinG )
            , ( "Sodium", " mg", .sodiumMg )
            ]

        left =
            List.filterMap identity
                [ case Food.unknown items of
                    0 ->
                        Nothing

                    1 ->
                        Just "1 unknown item"

                    n ->
                        Just (String.fromInt n ++ " unknown items")
                , case List.length (List.filter (\visit -> visit.food == Nothing) visits) of
                    0 ->
                        Nothing

                    n ->
                        Just (String.fromInt n ++ " McDonald’s without a receipt")
                ]

        note =
            if List.isEmpty left then
                Html.text ""

            else
                Html.p [ Attr.class "t-helper" ] [ Html.text ("Not counting " ++ String.join " or " left) ]

        numbers cell nutrition =
            List.map
                (\( _, unit, field ) -> cell [] [ Html.text (Maybe.map (\n -> Food.grouped (field n) ++ unit) nutrition |> Maybe.withDefault "?") ])
                columns

        row item =
            Html.tr []
                (Html.th [ Attr.scope "row" ]
                    [ Html.text
                        (if item.qty > 1 then
                            String.fromInt item.qty ++ " × " ++ item.name

                         else
                            item.name
                        )
                    ]
                    :: numbers Html.td item.nutrition
                )
    in
    if big then
        [ Html.table [ Attr.class "food-table" ]
            [ Html.thead []
                [ Html.tr []
                    (Html.td [] []
                        :: List.map (\( label, _, _ ) -> Html.th [ Attr.scope "col" ] [ Html.text label ]) columns
                    )
                ]
            , Html.tbody [] (List.map row items)
            , Html.tfoot [] [ Html.tr [] (Html.th [ Attr.scope "row" ] [ Html.text "Total" ] :: numbers Html.td (Just total)) ]
            ]
        , note
        ]

    else
        [ Html.dl [ Attr.class "food-totals" ]
            (List.map
                (\( label, unit, field ) ->
                    Html.div []
                        [ Html.dt [ Attr.class "t-helper" ] [ Html.text label ]
                        , Html.dd [] [ Html.text (Food.grouped (field total) ++ unit) ]
                        ]
                )
                columns
            )
        , note
        ]


{-| Each McDonald's done, with its first visit, in plan order.
-}
visitedStores : LiveResponse -> List ( Store, Visit )
visitedStores response =
    response.stores
        |> List.filterMap (\store -> visitTo store.id response.visits |> Maybe.map (Tuple.pair store))


{-| The first visit that counts for a store, if any.
-}
visitTo : String -> List Visit -> Maybe Visit
visitTo id visits =
    visits
        |> List.filter (doneAt id)
        |> List.sortBy .tapTs
        |> List.head


{-| The weather in two short lines, and the sky as tiny swatches labelled
Z, NW, NE, SE, SW; full screen, bigger swatches and where and when the
weather was read.
-}
viewWeatherTile : Int -> LiveResponse -> Bool -> List (Html Msg)
viewWeatherTile now response big =
    let
        degrees f =
            String.fromInt (round f) ++ "°F"

        lines =
            case response.weather of
                Just w ->
                    [ [ Maybe.map degrees w.temperatureF
                      , Maybe.map String.toLower w.summary
                      ]
                        |> List.filterMap identity
                        |> String.join " "
                        |> (\first -> first ++ (w.feelsLikeF |> Maybe.map (\f -> " · feels " ++ String.fromInt (round f) ++ "°") |> Maybe.withDefault ""))
                    , case w.windMph of
                        Just speed ->
                            "Wind "
                                ++ (w.windFrom |> Maybe.map (\d -> d ++ " ") |> Maybe.withDefault "")
                                ++ String.fromInt (round speed)
                                ++ (w.gustMph |> Maybe.map (\g -> ", gusts " ++ String.fromInt (round g)) |> Maybe.withDefault "")

                        Nothing ->
                            ""
                    ]
                        ++ (if big then
                                [ w.place ++ ", " ++ when now w.observedAt ]

                            else
                                []
                           )

                Nothing ->
                    [ "No weather yet" ]

        short label =
            if label == "Zenith" then
                "Z"

            else
                label
    in
    List.map (\line -> Html.p [ Attr.class "stats-line" ] [ Html.text line ]) (List.filter (not << String.isEmpty) lines)
        ++ [ Html.ul [ Attr.class "stats-sky", Attr.title "The sky now, simulated from the sun and the weather" ]
                (List.map
                    (\square ->
                        Html.li []
                            [ Html.span
                                [ Attr.class "stats-swatch"
                                , Attr.style "background-color" square.color
                                , Attr.attribute "role" "img"
                                , Attr.attribute "aria-label" (square.label ++ ": " ++ square.color)
                                ]
                                []
                            , Html.text (short square.label)
                            ]
                    )
                    response.sky
                )
           ]


{-| One bar from sunrise to sunset with the sun on it now; full screen,
the time of day by the sun and the twilight table too.
-}
viewSunTile : Int -> LiveResponse -> Bool -> List (Html Msg)
viewSunTile now response big =
    let
        sun =
            response.sun

        position =
            case ( sun.sunrise, sun.sunset ) of
                ( Just rise, Just set ) ->
                    Just (clamp 0 1 (toFloat (now - rise) / toFloat (max 1 (set - rise))))

                _ ->
                    Nothing

        time =
            Maybe.map NewYorkTime.clock >> Maybe.withDefault "—"
    in
    [ Html.div [ Attr.class "stats-sun" ]
        [ Html.span [ Attr.class "t-helper" ] [ Html.text (time sun.sunrise) ]
        , Html.span [ Attr.class "stats-sun-track" ]
            [ case position of
                Just x ->
                    Html.span [ Attr.class "stats-sun-now", Attr.style "left" (String.fromFloat (x * 100) ++ "%") ] []

                Nothing ->
                    Html.text ""
            ]
        , Html.span [ Attr.class "t-helper" ] [ Html.text (time sun.sunset) ]
        ]
    ]
        ++ (if big then
                [ Html.p [ Attr.class "stats-line" ] [ Html.text (SolarTime.describe now sun) ]
                , viewSun (Just response)
                ]

            else
                []
           )


{-| The next few stops (as many as fit); full screen, all of them: the
nickname, planned and actual arrival and the difference, with the address
small beneath, and the next stop marked.
-}
viewPlanTile : LiveResponse -> Bool -> List (Html Msg)
viewPlanTile response big =
    let
        visits =
            visitedStores response |> List.map (\( store, visit ) -> ( store.id, visit.arrivedAt ))

        actual store =
            visits |> List.filter (\( id, _ ) -> id == store.id) |> List.head |> Maybe.map Tuple.second

        next =
            response.stores |> List.filter (\store -> actual store == Nothing) |> List.head |> Maybe.map .id

        upcoming =
            if big then
                response.stores

            else
                -- From the latest visited, if any, then onward.
                let
                    lastDone =
                        response.stores
                            |> List.indexedMap Tuple.pair
                            |> List.filter (\( _, store ) -> actual store /= Nothing)
                            |> List.map Tuple.first
                            |> List.maximum
                            |> Maybe.withDefault 0
                in
                List.drop lastDone response.stores

        diff store =
            case ( store.arrive, actual store ) of
                ( _, Just _ ) ->
                    if List.member store.id (skippedIds response) then
                        Html.span [ Attr.class "plan-diff plan-skipped" ] [ Html.text "skip" ]

                    else
                        diffOf store

                _ ->
                    diffOf store

        diffOf store =
            case ( store.arrive, actual store ) of
                ( Just planned, Just at ) ->
                    let
                        minutes =
                            round (toFloat (planned - at) / 60000)
                    in
                    if minutes > 0 then
                        Html.span [ Attr.class "plan-diff plan-ahead" ] [ Html.text ("+" ++ String.fromInt minutes) ]

                    else if minutes < 0 then
                        Html.span [ Attr.class "plan-diff plan-behind" ] [ Html.text ("−" ++ String.fromInt -minutes) ]

                    else
                        Html.span [ Attr.class "plan-diff" ] [ Html.text "0" ]

                _ ->
                    Html.span [ Attr.class "plan-diff" ] []

        row store =
            Html.li
                ([ Attr.classList [ ( "plan-row", True ), ( "plan-next", Just store.id == next ), ( "plan-done", actual store /= Nothing ) ] ]
                    ++ (if Just store.id == next then
                            [ Attr.id "plan-next" ]

                        else
                            []
                       )
                )
                [ Html.span [ Attr.class "plan-name" ] [ Html.text store.name ]
                , Html.span [ Attr.class "plan-time" ] [ Html.text (Maybe.map NewYorkTime.clock store.arrive |> Maybe.withDefault "—") ]
                , if big then
                    Html.span [ Attr.class "plan-time" ] [ Html.text (Maybe.map NewYorkTime.clock (actual store) |> Maybe.withDefault "") ]

                  else
                    Html.text ""
                , diff store
                , if big then
                    Html.span [ Attr.class "plan-address t-helper" ] [ Html.text store.address ]

                  else
                    Html.text ""
                ]
    in
    if List.isEmpty response.stores then
        [ Html.p [ Attr.class "t-helper" ] [ Html.text "No route plan loaded." ] ]

    else
        [ Html.ol [ Attr.classList [ ( "plan-list", True ), ( "plan-list-full", big ) ] ] (List.map row upcoming) ]


{-| Today's sunrise, sunset and twilights, in New York time.
-}
viewSun : Maybe LiveResponse -> Html Msg
viewSun response =
    case response of
        Just { sun } ->
            let
                time =
                    Maybe.map NewYorkTime.clock >> Maybe.withDefault "—"

                row label morning evening =
                    Html.tr []
                        [ Html.th [ Attr.scope "row" ] [ Html.text label ]
                        , Html.td [] [ Html.text (time morning) ]
                        , Html.td [] [ Html.text (time evening) ]
                        ]
            in
            Html.table [ Attr.class "live-sun" ]
                [ Html.caption [] [ Html.text ("Today’s sun · solar noon " ++ NewYorkTime.clock sun.solarNoon) ]
                , Html.thead []
                    [ Html.tr []
                        [ Html.td [] []
                        , Html.th [ Attr.scope "col" ] [ Html.text "Morning" ]
                        , Html.th [ Attr.scope "col" ] [ Html.text "Evening" ]
                        ]
                    ]
                , Html.tbody []
                    [ row "Astronomical twilight" sun.astronomicalDawn sun.astronomicalDusk
                    , row "Nautical twilight" sun.nauticalDawn sun.nauticalDusk
                    , row "Civil twilight" sun.civilDawn sun.civilDusk
                    , row "Sunrise, sunset" sun.sunrise sun.sunset
                    ]
                ]

        Nothing ->
            Html.text ""


{-| The server's clock now: its time at the last response, plus however
long ago this browser received it. Ages and durations count from this, so
a viewer's wrong clock doesn't matter.
-}
serverNow : Model -> Maybe Int
serverNow model =
    case model.replay of
        Replaying { at } ->
            Just at

        _ ->
            serverNowLive model


serverNowLive : Model -> Maybe Int
serverNowLive model =
    model.latest
        |> Maybe.map
            (\{ response, receivedAt } ->
                let
                    sinceReceived =
                        case model.now of
                            Just now ->
                                max 0 (Time.posixToMillis now - Time.posixToMillis receivedAt)

                            Nothing ->
                                0
                in
                response.serverTs + sinceReceived
            )


status : Model -> String
status model =
    let
        problem =
            if model.failing then
                " Can’t reach the recorder; retrying."

            else
                ""
    in
    case ( model.latest, serverNow model ) of
        ( Just { response }, Just now ) ->
            case response.position of
                Nothing ->
                    "No position yet." ++ problem

                Just position ->
                    "Last position " ++ when now position.ts ++ "." ++ problem

        _ ->
            if model.failing then
                "Can’t reach the recorder; retrying."

            else
                "Connecting…"


{-| "12 min ago" for the first two hours, then the date and time in New
York, for every visitor: "November 21, 5:34 AM EST".
-}
when : Int -> Int -> String
when now ts =
    if now - ts < 2 * 3600000 then
        duration (now - ts) ++ " ago"

    else
        NewYorkTime.format ts


duration : Int -> String
duration ms =
    let
        seconds =
            max 0 ms // 1000
    in
    if seconds < 60 then
        String.fromInt seconds ++ " s"

    else if seconds < 3600 then
        String.fromInt (seconds // 60) ++ " min"

    else if seconds < 2 * 86400 then
        String.fromInt (seconds // 3600) ++ " h " ++ String.fromInt (modBy 60 (seconds // 60)) ++ " min"

    else
        String.fromInt (seconds // 86400) ++ " days"


{-| The map, stretched to fill its box like the simulator's "Stretch" map:
LiveMapData.stretchViewBox (just the McDonald's and the streets between
them) pulled to the box's width and height, with Manhattan spilling into
the padding around it (see .live-map-frame in live.html).

With a `shape`, the box is the frame's full height and `stretch` times as
wide as Manhattan's true proportions would make it (1 is undistorted), but
never wider than the frame; then all of that times `zoom`, with the frame
scrolling to show the rest, + and - buttons, and dragging with the mouse
(a hand cursor, closed while `dragging`). Without one, it fills the frame.

Zooming only spreads places apart: lines, dots and flags stay their size.

Only places stretch. Lines keep their widths (non-scaling strokes), the
dots and the last position are the ends of zero-length strokes, which keep
their shape, and the flags are small pictures of their own, pinned by
percentage. All sizes are in live.html, in screen pixels.

Bottom to top: Manhattan (light grey; simpler the further out, see
boroughAt), every street between McDonald's
(thin white), the start and finish flags, the planned route and the stores
(thick white and white dots, with every black outline drawn first so the
route and the dots join into one shape), the path walked (red, over the
white dots of the stores visited but under the rest, `walked`: redrawn
along the streets), a small dot of colour inside each white one (yellow; red once
visited; dark yellow while closed), and the last position (a small red
square). Over everything, each dot can be clicked to focus its store (one
at a time; click again to unfocus), which shows a little box beside it with
its name and when it next opens or closes (see viewFocus).
-}
viewMap : Maybe { stretch : Float, zoom : Float, outlineZoom : Float, dragging : Bool } -> Maybe Focused -> List (List ( Float, Float )) -> Maybe Int -> Maybe LiveResponse -> Html Msg
viewMap shape focused walked now response =
    let
        position =
            Maybe.andThen .position response

        placed =
            Maybe.map (\p -> Projection.toMap { lat = p.lat, lon = p.lon }) position

        stores =
            Maybe.map .stores response |> Maybe.withDefault []

        spots =
            Maybe.map .posts response |> Maybe.withDefault [] |> postSpots

        visited =
            Maybe.map .visits response
                |> Maybe.withDefault []
                |> List.filterMap
                    (\v ->
                        case v.match of
                            Matched id ->
                                Just id

                            Skipped id ->
                                Just id

                            _ ->
                                Nothing
                    )

        skipped =
            Maybe.map skippedIds response |> Maybe.withDefault []

        -- When I got to (or skipped) a store, if it's done.
        firstVisit id =
            Maybe.map .visits response
                |> Maybe.withDefault []
                |> visitTo id
                |> Maybe.map (.arrivedAt >> Tuple.pair (List.member id skipped))

        foodAt id =
            Maybe.map .visits response
                |> Maybe.withDefault []
                |> visitTo id
                |> Maybe.andThen .food

        pipClass store =
            if List.member store.id skipped then
                "live-pip live-pip-visited live-pip-skipped"

            else if List.member store.id visited then
                "live-pip live-pip-visited"

            else if now |> Maybe.map (\ms -> not (isOpen ms store)) |> Maybe.withDefault False then
                "live-pip live-pip-closed"

            else
                "live-pip"

        planned =
            Maybe.map .plannedTrack response |> Maybe.withDefault []

        plannedLine class =
            if List.isEmpty planned then
                []

            else
                [ viewLine class planned ]

        layer =
            Svg.svg
                [ SvgAttr.viewBox LiveMapData.stretchViewBox
                , SvgAttr.preserveAspectRatio "none"
                , SvgAttr.class "live-map-layer"
                ]
    in
    Html.div [ Attr.class "live-map" ]
        [ shape |> Maybe.map (.zoom >> viewZoomButtons) |> Maybe.withDefault (Html.text "")
        , Html.div
            [ Attr.class "live-map-frame"
            , Attr.id mapFrameId
            , Attr.classList
                [ ( "live-map-draggable", shape /= Nothing )
                , ( "live-map-dragging", Maybe.map .dragging shape == Just True )
                ]
            , case shape of
                Just _ ->
                    Events.preventDefaultOn "mousedown" (Decode.map (\drag -> ( DragStart drag, True )) dragStart)

                Nothing ->
                    Attr.class ""
            , onTouch shape "touchstart" TouchStarted
            , onTouch shape "touchmove" TouchMoved
            , onTouch shape "touchend" TouchEnded
            , onTouch shape "touchcancel" TouchEnded
            , Attr.attribute "role" "img"
            , Attr.attribute "aria-label" "Map of Manhattan, stretched to fill the page: the streets between McDonald's, the planned route from start flag to finish flag, the path I've walked, every McDonald's (visited, not yet, or closed now) and my last position"
            ]
            [ -- Zoomed in, the box gets half a frame of empty margin all
              -- round (live.html, .live-map-zoomed), so any place on it,
              -- even at its edge, can be scrolled to the middle.
              Html.div
                [ Attr.class "live-map-scene"
                , Attr.classList [ ( "live-map-zoomed", Maybe.map .zoom shape |> Maybe.map (\z -> z > 1) |> Maybe.withDefault False ) ]
                ]
                [ Html.div
                (Attr.class "live-map-box"
                    :: (case ( shape, stretchBox ) of
                            ( Just { stretch, zoom }, [ _, _, width, height ] ) ->
                                [ Attr.id mapBoxId
                                , Attr.style "aspect-ratio" (String.fromFloat (width * stretch) ++ " / " ++ String.fromFloat height)
                                , Attr.style "height" (String.fromFloat (zoom * 100) ++ "cqh")
                                , Attr.style "max-width" (String.fromFloat (zoom * 100) ++ "cqw")
                                ]

                            _ ->
                                []
                       )
                )
                [ layer
                    [ Svg.Lazy.lazy viewBorough (Maybe.map .outlineZoom shape |> Maybe.withDefault 1)
                    , Svg.path [ SvgAttr.class "live-network", SvgAttr.d LiveMapData.networkPath ] []
                    ]
                , Html.div [ Attr.class "live-map-layer" ]
                    ((List.head planned |> Maybe.andThen (nearestStore stores) |> Maybe.map (\start -> [ viewFlag Start start ]) |> Maybe.withDefault [])
                        ++ (List.head (List.reverse planned) |> Maybe.andThen (nearestStore stores) |> Maybe.map (\end -> [ viewFlag Finish end ]) |> Maybe.withDefault [])
                    )
                , layer
                    (plannedLine "live-planned-casing"
                        ++ List.map (viewStore "live-store-casing") stores
                        ++ plannedLine "live-planned"
                        -- A visited store's white dot goes under the path
                        -- walked, which ran through it; one not visited yet
                        -- goes over, so a path passing by doesn't cross it.
                        ++ List.map (viewStore "live-store") (List.filter (\store -> List.member store.id visited) stores)
                        ++ List.map viewTrack walked
                        ++ List.map (viewStore "live-store") (List.filter (\store -> not (List.member store.id visited)) stores)
                        ++ List.map (\store -> viewStore (pipClass store) store) stores
                        ++ (placed |> Maybe.map viewMe |> Maybe.withDefault [])
                        ++ List.map (\store -> viewStoreHit (focused == Just (FocusedStore store.id)) store) stores
                    )
                , Html.div [ Attr.class "live-map-layer" ]
                    (List.map (viewPostPin focused) spots)
                , Html.div [ Attr.class "live-map-layer" ]
                    ((stores
                        |> List.filter (\store -> Just (FocusedStore store.id) == focused)
                        |> List.map (\store -> viewFocus now (firstVisit store.id) (foodAt store.id) store)
                     )
                        ++ (spots
                                |> List.filter (\spot -> Just (FocusedPosts (spotId spot)) == focused)
                                |> List.map (viewPostsFocus now)
                           )
                    )
                ]
                ]
            ]
        ]


{-| A touch handler on the zoomable map; nothing on a fixed one.
-}
onTouch : Maybe a -> String -> (Touch -> Msg) -> Html.Attribute Msg
onTouch shape event toMsg =
    case shape of
        Just _ ->
            Events.on event (Decode.map toMsg touchDecoder)

        Nothing ->
            Attr.class ""


{-| The store whose dot a flag goes over: the one nearest an end of the
planned route, which starts and finishes on the sidewalk a little off the
store's own point. As [lat, lon], like the route.
-}
nearestStore : List Store -> ( Float, Float ) -> Maybe ( Float, Float )
nearestStore stores ( lat, lon ) =
    stores
        |> List.sortBy (\store -> (store.lat - lat) ^ 2 + ((store.lon - lon) * cos (degrees lat)) ^ 2)
        |> List.head
        |> Maybe.map (\store -> ( store.lat, store.lon ))


{-| A press of the main mouse button on the map: where, and how far the
map (the event's currentTarget) is scrolled.
-}
dragStart : Decoder Drag
dragStart =
    Decode.field "button" Decode.int
        |> Decode.andThen
            (\button ->
                if button == 0 then
                    Decode.map4 Drag
                        (Decode.field "clientX" Decode.float)
                        (Decode.field "clientY" Decode.float)
                        (Decode.at [ "currentTarget", "scrollLeft" ] Decode.float)
                        (Decode.at [ "currentTarget", "scrollTop" ] Decode.float)

                else
                    Decode.fail "not the main button"
            )


{-| Where a point in map coordinates sits in the stretched map's box, as
CSS percentages from its left and top.
-}
boxPercent : ( Float, Float ) -> Maybe ( String, String )
boxPercent ( x, y ) =
    case stretchBox of
        [ minX, minY, width, height ] ->
            Just
                ( String.fromFloat ((x - minX) / width * 100) ++ "%"
                , String.fromFloat ((y - minY) / height * 100) ++ "%"
                )

        _ ->
            Nothing


stretchBox : List Float
stretchBox =
    LiveMapData.stretchViewBox |> String.words |> List.filterMap String.toFloat


{-| A McDonald's weekly hours: the archive's, from the day it replays, or
the site's current ones (LiveMapData.openWindows). Nothing for a store
that has neither (a hand-written plan's).
-}
storeWindows : Store -> Maybe (List ( Int, Int ))
storeWindows store =
    case store.openWindows of
        Just windows ->
            Just windows

        Nothing ->
            Dict.get store.id LiveMapData.openWindows


{-| Whether a McDonald's is open at this moment, from its weekly hours
(storeWindows). A store without hours counts as open.
-}
isOpen : Int -> Store -> Bool
isOpen ms store =
    case storeWindows store of
        Just windows ->
            let
                minute =
                    NewYorkTime.minuteOfWeek ms
            in
            List.any (\( from, to ) -> minute >= from && minute < to) windows

        Nothing ->
            True


{-| One stretch of the path walked, along the streets (see
walkedAlongStreets), already in map coordinates.
-}
viewTrack : List ( Float, Float ) -> Svg Msg
viewTrack segment =
    Svg.polyline
        [ SvgAttr.class "live-track"
        , SvgAttr.points
            (segment
                |> List.map (\( x, y ) -> String.fromFloat (toFloat (round (x * 10)) / 10) ++ "," ++ String.fromFloat (toFloat (round (y * 10)) / 10))
                |> String.join " "
            )
        ]
        []


{-| A line through [lat, lon] points, in map coordinates.
-}
viewLine : String -> List ( Float, Float ) -> Svg Msg
viewLine class segment =
    Svg.polyline
        [ SvgAttr.class class
        , SvgAttr.points
            (segment
                |> List.map
                    (\( lat, lon ) ->
                        let
                            ( x, y ) =
                                Projection.toMap { lat = lat, lon = lon }
                        in
                        String.fromFloat (toFloat (round (x * 10)) / 10) ++ "," ++ String.fromFloat (toFloat (round (y * 10)) / 10)
                    )
                |> String.join " "
            )
        ]
        []


{-| A flag at the start (green) or the end (checkered) of the course, at
the store where the planned route starts or finishes (see nearestStore): a waving flag centred just
above the store's dot (flagBesideX, flagBesideY). It's drawn as if
held by a leaning pole, which isn't drawn. It's a small picture of its own, pinned by percentage to its
place on the stretched map (see viewMap), so it never stretches. Its
drawing is in flag units, flagUnitsPerPixel to a screen pixel. It's drawn
under the route and the dots.

The (unseen) pole stands on the point and leans left (its top is flagPoleFoot left
of its foot), so it slopes down from left to right. The flag hangs upright
from the top, its left edge along the pole (see flagPoint). The checks are
drawn one by one, shaped like the cloth, so they wave and lean with it.
-}
viewFlag : Flag -> ( Float, Float ) -> Html Msg
viewFlag flag ( lat, lon ) =
    let
        ( name, cloth ) =
            case flag of
                Start ->
                    ( "Start", "live-flag-cloth live-flag-start" )

                Finish ->
                    ( "Finish", "live-flag-cloth live-flag-finish" )

        whole =
            flagShape ( 0, 1200 ) ( 0, 750 )

        -- The picture's frame, in flag units around the pole's foot (0, 0),
        -- with room for the outline.
        ( left, top ) =
            ( -400, -2260 )

        ( width, height ) =
            ( 1360, 2320 )

        px units =
            String.fromFloat (units / flagUnitsPerPixel) ++ "px"
    in
    case boxPercent (Projection.toMap { lat = lat, lon = lon }) of
        Just ( pinLeft, pinTop ) ->
            Html.div
                [ Attr.class "live-flag-pin"
                , Attr.style "left" pinLeft
                , Attr.style "top" pinTop
                ]
                [ Svg.svg
                    [ SvgAttr.class "live-flag"
                    , SvgAttr.viewBox (String.join " " (List.map String.fromFloat [ left, top, width, height ]))
                    , Attr.style "left" (px (left + flagBesideX))
                    , Attr.style "top" (px (top + flagBesideY))
                    , Attr.style "width" (px width)
                    , Attr.style "height" (px height)
                    ]
                    [ Svg.title [] [ Svg.text name ]
                    , Svg.g [ SvgAttr.transform ("translate(" ++ String.fromFloat -flagPoleFoot ++ ",0)") ]
                        ([ Svg.polygon [ SvgAttr.class cloth, SvgAttr.points whole ] [] ]
                            ++ (if flag == Finish then
                                    flagChecks

                                else
                                    []
                               )
                            ++ [ Svg.polygon [ SvgAttr.class "live-flag-outline", SvgAttr.points whole ] [] ]
                        )
                    ]
                ]

        Nothing ->
            Html.text ""


{-| How far (in flag units) the flag is moved from where the unseen pole
would hold it, to sit centred just above its dot instead: the cloth's
middle (600 along and 375 down, see flagPoint) over the dot's centre, and its lowest point (the wave's trough, 75
below the cloth's bottom, which is flagPoleHeight - 750 above the foot)
12px above the dot's centre, so about 4px clear of the 16px dot.
-}
flagBesideX : Float
flagBesideX =
    flagPoleFoot - 600 - flagPoleFoot * 375 / flagPoleHeight


flagBesideY : Float
flagBesideY =
    (flagPoleHeight - 750 - 75) - 12 * flagUnitsPerPixel


{-| The flag's size on screen: how many of its units make a pixel. (At 62,
it's as big as it was when the map wasn't stretched, on desktop.)
-}
flagUnitsPerPixel : Float
flagUnitsPerPixel =
    62


type Flag
    = Start
    | Finish


flagPoleHeight : Float
flagPoleHeight =
    2100


{-| How far right of the pole's top its foot is: about 8 degrees of lean.
In the flag's own coordinates the top is at x = 0, so viewFlag moves the
whole flag this far left to stand the foot on the point.
-}
flagPoleFoot : Float
flagPoleFoot =
    300


{-| Where a point of the cloth goes, `u` along it (0 at the pole, 1200 at
the far edge) and `v` down it (0 at the top, 750 at the bottom). The wave
(flagWave) lifts or drops the whole height of the cloth alike at each `u`,
and the cloth leans with the pole: every point is further right the lower
it is, so both side edges slope like the pole.
-}
flagPoint : Float -> Float -> ( Float, Float )
flagPoint u v =
    ( u + flagPoleFoot * v / flagPoleHeight
    , -flagPoleHeight + v + flagWave u
    )


{-| An outline of the part of the cloth from `u0` to `u1` along it and `v0`
to `v1` down it, as polygon points: its top and bottom edges traced every
50 along, so they curve with the wave.
-}
flagShape : ( Float, Float ) -> ( Float, Float ) -> String
flagShape ( u0, u1 ) ( v0, v1 ) =
    let
        steps =
            round ((u1 - u0) / 50)

        us =
            List.map (\i -> u0 + (u1 - u0) * toFloat i / toFloat steps) (List.range 0 steps)

        point v u =
            let
                ( px, py ) =
                    flagPoint u v
            in
            String.fromFloat (toFloat (round (px * 10)) / 10) ++ "," ++ String.fromFloat (toFloat (round (py * 10)) / 10)
    in
    String.join " " (List.map (point v0) us ++ List.map (point v1) (List.reverse us))


{-| How far the wave moves the cloth up (negative) or down at `u` along it:
up 75 at u = 300, down 75 at u = 900.
-}
flagWave : Float -> Float
flagWave u =
    if u <= 600 then
        let
            t =
                u / 600
        in
        -300 * t * (1 - t)

    else
        let
            t =
                (u - 600) / 600
        in
        300 * t * (1 - t)


{-| The finish flag's black checks, 4 by 3 on the cloth (white under them),
black in the corner by the top of the pole.
-}
flagChecks : List (Svg Msg)
flagChecks =
    List.range 0 3
        |> List.concatMap
            (\col ->
                List.range 0 2
                    |> List.filter (\row -> modBy 2 (col + row) == 0)
                    |> List.map
                        (\row ->
                            Svg.polygon
                                [ SvgAttr.class "live-flag-check"
                                , SvgAttr.points
                                    (flagShape
                                        ( toFloat col * 300, toFloat (col + 1) * 300 )
                                        ( toFloat row * 250, toFloat (row + 1) * 250 )
                                    )
                                ]
                                []
                        )
            )


{-| A store's dot: the round end of a zero-length stroke, so it stays
round on the stretched map. Its size is its stroke width (live.html).
-}
viewStore : String -> Store -> Svg Msg
viewStore class store =
    let
        ( x, y ) =
            Projection.toMap { lat = store.lat, lon = store.lon }
    in
    Svg.path
        [ SvgAttr.class class
        , SvgAttr.d (dotPath ( x, y ))
        ]
        [ Svg.title [] [ Svg.text store.name ] ]


{-| What's clicked to focus a store: a bigger, invisible dot over its dot.
-}
viewStoreHit : Bool -> Store -> Svg Msg
viewStoreHit selected store =
    Svg.path
        [ SvgAttr.class "live-store-hit"
        , if selected then
            SvgAttr.id focusedDotId

          else
            SvgAttr.class "live-store-hit"
        , SvgAttr.d (dotPath (Projection.toMap { lat = store.lat, lon = store.lon }))
        , Svg.Events.onClick (Focus (FocusedStore store.id))
        ]
        [ Svg.title [] [ Svg.text store.name ] ]


{-| Posts made at one spot, newest first, and where (map coordinates): the
newest's place.
-}
type alias Spot =
    { at : ( Float, Float )
    , posts : List Post
    }


spotId : Spot -> String
spotId spot =
    List.head spot.posts |> Maybe.map .id |> Maybe.withDefault ""


{-| Posts within this many feet of each other share a pin: about a
block, so a McDonald's gets one pin, not a pile.
-}
spotRadius : Float
spotRadius =
    250


{-| The posts with a place, gathered into spots: each joins the first
spot (newest first) within spotRadius of it, or starts its own.
-}
postSpots : List Post -> List Spot
postSpots posts =
    posts
        |> List.filterMap (\post -> Maybe.map (\( lat, lon ) -> ( Projection.toMap { lat = lat, lon = lon }, post )) post.at)
        |> List.foldl
            (\( at, post ) spots ->
                joinFirstNear at post spots
                    |> Maybe.withDefault (spots ++ [ { at = at, posts = [ post ] } ])
            )
            []


{-| The spots with `post` added to the first within spotRadius of `at`;
Nothing if none is.
-}
joinFirstNear : ( Float, Float ) -> Post -> List Spot -> Maybe (List Spot)
joinFirstNear ( x, y ) post spots =
    case spots of
        [] ->
            Nothing

        spot :: rest ->
            let
                ( sx, sy ) =
                    spot.at
            in
            if (sx - x) ^ 2 + (sy - y) ^ 2 <= spotRadius ^ 2 then
                Just ({ spot | posts = spot.posts ++ [ post ] } :: rest)

            else
                Maybe.map ((::) spot) (joinFirstNear ( x, y ) post rest)


{-| A spot's pin on the map (see postDot), on its place.
-}
viewPostPin : Maybe Focused -> Spot -> Html Msg
viewPostPin focused spot =
    case boxPercent spot.at of
        Just ( left, top ) ->
            postDot focused
                (FocusedPosts (spotId spot))
                spot.posts
                ([ Attr.style "left" left, Attr.style "top" top ]
                    ++ (if focused == Just (FocusedPosts (spotId spot)) then
                            [ Attr.id focusedDotId ]

                        else
                            []
                       )
                )

        Nothing ->
            Html.text ""


{-| A spot's posts in a box beside its pin on the map (see postsBox): right
of it, or left near the map's right edge; down from it near the top, up
from it near the bottom.
-}
viewPostsFocus : Maybe Int -> Spot -> Html Msg
viewPostsFocus now spot =
    case boxPercent spot.at of
        Just ( left, top ) ->
            let
                percent text =
                    String.toFloat (String.dropRight 1 text) |> Maybe.withDefault 0
            in
            postsBox now
                (FocusedPosts (spotId spot))
                spot.posts
                [ ( "live-focus-left", percent left > 55 )
                , ( "live-focus-below", percent top < 30 )
                , ( "live-focus-above", percent top > 70 )
                ]
                [ Attr.style "left" left, Attr.style "top" top ]

        Nothing ->
            Html.text ""


{-| Posts' dot, on the map or the timeline: small and red (the newest
post's kind, or how many posts, in its tooltip). `attributes` place it.
Clicked, it opens `target`, the posts' box (see postsBox).
-}
postDot : Maybe Focused -> Focused -> List Post -> List (Html.Attribute Msg) -> Html Msg
postDot focused target posts attributes =
    case posts of
        newest :: _ ->
            let
                count =
                    List.length posts

                label =
                    if count == 1 then
                        "A " ++ postKind newest.content

                    else
                        String.fromInt count ++ " posts"
            in
            Html.button
                ([ Attr.classList
                    [ ( "live-post-pin", True )
                    , ( "live-post-pin-open", focused == Just target )
                    ]
                 , Attr.type_ "button"
                 , Attr.attribute "aria-label" label
                 , Attr.title label
                 , Events.onClick (Focus target)
                 ]
                    ++ attributes
                )
                []

        [] ->
            Html.text ""


postKind : PostContent -> String
postKind content =
    case content of
        Text _ ->
            "note"

        Photo _ _ ->
            "photo"

        Video _ _ ->
            "video"

        Voice _ ->
            "voice note"

        Pair _ ->
            "DoubleTake"


{-| Posts, newest first, in a box beside their dot: each as the feed shows
it, and when. Scrolls when there are many; × closes it (on a phone it's a
sheet over the dot, so the dot can't). Presses inside don't drag the map,
so video controls work. `classes` and `attributes` place it.
-}
postsBox : Maybe Int -> Focused -> List Post -> List ( String, Bool ) -> List (Html.Attribute Msg) -> Html Msg
postsBox now target posts classes attributes =
    Html.div
        ([ Attr.classList (( "live-focus", True ) :: ( "live-focus-posts", True ) :: classes)
         , Events.stopPropagationOn "mousedown" (Decode.succeed ( NoOp, True ))
         ]
            ++ attributes
        )
        (Html.button
            [ Attr.class "live-focus-close"
            , Attr.type_ "button"
            , Attr.attribute "aria-label" "Close"
            , Events.onClick (Focus target)
            ]
            [ Icon.view Icon.Close ]
            :: List.map
                (\post ->
                    Html.div [ Attr.class "live-focus-post" ]
                        [ viewPostContent (inBox post.content)
                        , case now of
                            Just ms ->
                                Html.span [ Attr.class "live-focus-when" ] [ Html.text (when ms post.ts) ]

                            Nothing ->
                                Html.text ""
                        ]
                )
                posts
        )


{-| The posts gathered into moments for the timeline, by `timeOf` (see
onWalkDay): each joins the newest moment (newest first) if within
momentMinutes of its newest post, or starts its own.
-}
postMoments : (Int -> Int) -> List Post -> List (List Post)
postMoments timeOf posts =
    posts
        |> List.sortBy (.ts >> timeOf >> negate)
        |> List.foldl
            (\post moments ->
                case moments of
                    (newest :: rest) :: others ->
                        if timeOf newest.ts - timeOf post.ts <= momentMinutes * 60000 then
                            (newest :: rest ++ [ post ]) :: others

                        else
                            [ post ] :: moments

                    _ ->
                        [ post ] :: moments
            )
            []
        |> List.reverse


{-| Posts this close in time share a dot on the timeline: about a dot's
width on a phone at three hours to a screen.
-}
momentMinutes : Int
momentMinutes =
    10


{-| A time moved to the same time of day (New York's) on the walk's day,
the day of the plan's first arrival: so on the timeline every post shows
at the time of day it was made, whatever the date. Unchanged without a
plan.
-}
onWalkDay : List Store -> Int -> Int
onWalkDay stores ts =
    let
        timeOfDay t =
            modBy 1440 (NewYorkTime.minuteOfWeek t) * 60000 + modBy 60000 t
    in
    case List.filterMap .arrive stores |> List.minimum of
        Just start ->
            start - timeOfDay start + timeOfDay ts

        Nothing ->
            ts


momentId : List Post -> String
momentId posts =
    List.head posts |> Maybe.map .id |> Maybe.withDefault ""


{-| A post as it fits a map box: a DoubleTake as its one cut video (the
side-by-side player needs the page's width).
-}
inBox : PostContent -> PostContent
inBox content =
    case content of
        Pair { cut } ->
            Video cut.url cut.posterUrl

        other ->
            other


{-| The focused store's box, beside its dot (right of it, or left near the
map's right edge): its name, and when I visited it (see visitNote), with
the calories of what I ate if there was a receipt, or, if I
haven't yet, when it next opens or closes (see hoursNote).
-}
viewFocus : Maybe Int -> Maybe ( Bool, Int ) -> Maybe (List Food.Item) -> Store -> Html Msg
viewFocus now visitedAt food store =
    let
        note =
            case ( visitedAt, now ) of
                ( Just ts, _ ) ->
                    Just (visitNote now ts ++ (Maybe.map (\f -> " · " ++ Food.caloriesText f) food |> Maybe.withDefault ""))

                ( Nothing, Just ms ) ->
                    hoursNote ms store

                ( Nothing, Nothing ) ->
                    Nothing
    in
    case boxPercent (Projection.toMap { lat = store.lat, lon = store.lon }) of
        Just ( left, top ) ->
            Html.div
                [ Attr.classList
                    [ ( "live-focus", True )
                    , ( "live-focus-left", (String.toFloat (String.dropRight 1 left) |> Maybe.withDefault 0) > 70 )
                    ]
                , Attr.style "left" left
                , Attr.style "top" top
                ]
                [ Html.strong [] [ Html.text store.name ]
                , case note of
                    Just text ->
                        Html.span [] [ Html.text text ]

                    Nothing ->
                        Html.text ""
                ]

        Nothing ->
            Html.text ""


{-| "Visited 5:34 AM", or with the date when that's more than 18 hours ago
(or the clock's not known yet): "Visited November 21, 5:34 AM EST". A
store skipped for being closed: "Skipped (closed) 5:34 AM".
-}
visitNote : Maybe Int -> ( Bool, Int ) -> String
visitNote now ( skipped, ts ) =
    let
        verb =
            if skipped then
                "Skipped (closed) "

            else
                "Visited "
    in
    case now of
        Just ms ->
            if ms - ts <= 18 * 3600000 then
                verb ++ NewYorkTime.clock ts

            else
                verb ++ NewYorkTime.format ts

        Nothing ->
            verb ++ NewYorkTime.format ts


{-| When a store next closes, if it's open ("Open until 11:00 PM"), or next
opens, if it's closed ("Opens 5:00 AM"), from its weekly hours
(storeWindows). The day is added when that's more than 18 hours
off ("Opens Monday 6:00 AM"). Nothing for a store without hours.
-}
hoursNote : Int -> Store -> Maybe String
hoursNote ms store =
    let
        week =
            7 * 1440

        minute =
            NewYorkTime.minuteOfWeek ms

        at minutesAhead =
            let
                moment =
                    ms + minutesAhead * 60000
            in
            if minutesAhead > 18 * 60 then
                NewYorkTime.weekday moment ++ " " ++ NewYorkTime.clock moment

            else
                NewYorkTime.clock moment
    in
    storeWindows store
        |> Maybe.andThen
            (\windows ->
                if windows == [ ( 0, week ) ] then
                    Just "Open 24 hours"

                else
                    case List.filter (\( from, to ) -> minute >= from && minute < to) windows of
                        ( _, to ) :: _ ->
                            let
                                -- Open past Sunday midnight: the week's first window carries on.
                                closes =
                                    if to == week then
                                        case List.filter (\( from, _ ) -> from == 0) windows of
                                            ( _, mondayTo ) :: _ ->
                                                week + mondayTo

                                            [] ->
                                                to

                                    else
                                        to
                            in
                            Just ("Open until " ++ at (closes - minute))

                        [] ->
                            let
                                opens =
                                    case List.filter (\( from, _ ) -> from > minute) windows |> List.map Tuple.first |> List.minimum of
                                        Just from ->
                                            Just from

                                        Nothing ->
                                            windows |> List.map (Tuple.first >> (+) week) |> List.minimum
                            in
                            opens |> Maybe.map (\from -> "Opens " ++ at (from - minute))
            )


{-| A zero-length line at a point, whose stroke's end caps make a dot. (A
hair's length, not none: some browsers skip a stroke of no length.)
-}
dotPath : ( Float, Float ) -> String
dotPath ( x, y ) =
    "M" ++ String.fromFloat x ++ "," ++ String.fromFloat y ++ " h0.01"


{-| The last position: a small red square with a white edge, the square
ends of zero-length strokes (see dotPath), so it stays square however the
map stretches.
-}
viewMe : ( Float, Float ) -> List (Svg Msg)
viewMe xy =
    [ Svg.path [ SvgAttr.class "live-me-edge", SvgAttr.d (dotPath xy) ] []
    , Svg.path [ SvgAttr.class "live-me", SvgAttr.d (dotPath xy) ] []
    ]


viewPosts : Model -> Html Msg
viewPosts model =
    case Maybe.map .response model.latest of
        Just response ->
            if List.isEmpty response.posts then
                Html.text ""

            else
                -- Keyed by post, so a video that's playing keeps playing
                -- when a newer post arrives above it. Each: its time of
                -- day (no date: it's the walk's day), the post, then likes
                -- and comments. Each has an id, "post-" and its id, so a
                -- link can name it (…/blog#post-…; the page scrolls to it
                -- once it's drawn).
                Html.Keyed.ul [ Attr.class "live-posts" ]
                    (List.map
                        (\post ->
                            ( post.id
                            , Html.li [ Attr.class "live-post", Attr.id ("post-" ++ post.id) ]
                                [ Html.p [ Attr.class "live-post-when" ] [ Html.text (NewYorkTime.clock post.ts) ]
                                , viewPostContent post.content
                                , case model.replay of
                                    Replaying r ->
                                        viewArchivedComments r post.id

                                    _ ->
                                        Html.map GuestsMsg (Guests.viewPost (model.origin ++ pathOf model.site model.route) post.id model.guests)
                                ]
                            )
                        )
                        response.posts
                    )

        Nothing ->
            Html.text ""


{-| Media from media.mctrot.nyc: a photo (its thumbnail or full size,
whichever is sharp on this screen; not a link), and video and voice that only fetch their headers until played.
-}
viewPostContent : PostContent -> Html Msg
viewPostContent content =
    case content of
        Text text ->
            Html.p [ Attr.class "live-post-text" ] [ Html.text text ]

        Photo url thumbUrl ->
            Html.div [ Attr.class "live-post-photo" ]
                [ Html.img
                    ([ Attr.src url
                     , Attr.alt "Photo"
                     , Attr.attribute "loading" "lazy"
                     ]
                        ++ (case thumbUrl of
                                -- Long sides 400 and 1600 px: the browser
                                -- takes the thumbnail only where it's sharp
                                -- (a small 1x screen); phones get full size.
                                Just thumb ->
                                    [ Attr.attribute "srcset" (thumb ++ " 400w, " ++ url ++ " 1600w")
                                    , Attr.attribute "sizes" "(min-width: 30rem) 28rem, calc(100vw - 32px)"
                                    ]

                                Nothing ->
                                    []
                           )
                    )
                    []
                ]

        Video url posterUrl ->
            Html.video
                ([ Attr.src url
                 , Attr.controls True
                 , Attr.attribute "preload" "metadata"
                 , Attr.attribute "playsinline" ""
                 , Attr.class "live-post-video"
                 ]
                    ++ (posterUrl |> Maybe.map (\p -> [ Attr.attribute "poster" p ]) |> Maybe.withDefault [])
                )
                []

        Pair { cut, first, second } ->
            let
                poster name clip =
                    clip.posterUrl |> Maybe.map (Attr.attribute name) |> Maybe.withDefault (Attr.class "")
            in
            Html.node "mctrot-pair"
                [ Attr.class "live-post-pair"
                , Attr.attribute "cut" cut.url
                , poster "cut-poster" cut
                , Attr.attribute "first" first.url
                , poster "first-poster" first
                , Attr.attribute "second" second.url
                , poster "second-poster" second
                ]
                []

        Voice url ->
            Html.audio
                [ Attr.src url
                , Attr.controls True
                , Attr.attribute "preload" "metadata"
                , Attr.class "live-post-voice"
                ]
                []



-- REPLAY


{-| A finished event's replay (flag `archive`): loading its JSON, unable
to, or showing it at a moment, playing on by itself or not.
-}
type Replay
    = NotReplay
    | ReplayLoading String
    | ReplayFailed String String
    | Replaying ReplayState


{-| `at`: the moment shown, ms since epoch. `speed`: while playing, how
many ms of the event pass in one of the viewer's.
-}
type alias ReplayState =
    { archive : Archive
    , at : Int
    , playing : Bool
    , speed : Int

    -- What playback last opened on the map by itself (see autoClick).
    , autoFocus : Maybe Focused

    -- The slider's being dragged while playing: playback holds still
    -- under it, and carries on from where it's let go.
    , scrubbing : Bool

    -- Playing on by itself to a moment, at its own speed, and stopping
    -- there (see PlayToPost). Anything the viewer does to the replay
    -- cancels it.
    , scrubToward : Maybe { at : Int, speed : Int }
    }


{-| The archive (recorder/export/export-archive.ts): everything /live
showed over the event, each part with its own time, so what /live would
have answered at any moment can be worked out (see `snapshot`).
-}
type alias Archive =
    { from : Int
    , to : Int
    , stores : List Store
    , plannedTrack : List ( Float, Float )

    -- Every fix, in time order: the position at a moment is the last
    -- one at or before it.
    , points : Array Position

    -- The path walked as the server simplified it, split where GPS was
    -- lost, each point with its time; and the same, snapped to the
    -- streets once, piece by piece (SnapToStreets.pieces).
    , track : List (List TrackPoint)
    , walked : List (List WalkedPiece)
    , visits : List Visit

    -- Oldest first, each with when /live first had it.
    , posts : List ( Int, Post )

    -- Each with when the recorder fetched it.
    , weather : List ( Int, Weather )
    , sky : List ( Int, List SkySquare )

    -- One per New York date the event touches (at least one).
    , sun : Sun
    , suns : List Sun
    , radio : List Radio.NowPlaying
    , comments : List ArchivedComment
    }


type alias TrackPoint =
    { ts : Int
    , lat : Float
    , lon : Float
    }


{-| A point of the path walked: its time, where it is on the map, and the
way there along the streets from the point before (or just itself, for a
stretch's first).
-}
type alias WalkedPiece =
    { ts : Int
    , point : ( Float, Float )
    , piece : List ( Float, Float )
    }


{-| An approved guest comment, shown once it was made.
-}
type alias ArchivedComment =
    { postId : String
    , name : String
    , link : Maybe String
    , text : String
    , ts : Int
    }


{-| A day in about a minute and a half to start with; see `speeds`.
-}
defaultSpeed : Int
defaultSpeed =
    600


{-| The scrubber's speeds, with what each says: event time per second.
-}
speeds : List ( Int, String )
speeds =
    [ ( 60, "1 min/s" ), ( 600, "10 min/s" ), ( 3600, "1 h/s" ) ]


fetchArchive : String -> Cmd Msg
fetchArchive url =
    Http.get { url = url, expect = Http.expectJson GotArchive (archiveDecoder (directoryOf url)) }


{-| Up to and including the last "/": media paths in the archive
("media/…") are relative to the JSON file.
-}
directoryOf : String -> String
directoryOf url =
    case List.reverse (String.indexes "/" url) of
        last :: _ ->
            String.left (last + 1) url

        [] ->
            ""


archiveDecoder : String -> Decoder Archive
archiveDecoder base =
    Decode.map2 Tuple.pair (Decode.field "format" Decode.string) (Decode.field "version" Decode.int)
        |> Decode.andThen
            (\( format, version ) ->
                if format == "mctrot-archive" && version == 1 then
                    Decode.at [ "place", "name" ] Decode.string |> Decode.andThen (archiveV1Decoder base)

                else
                    Decode.fail ("not an archive this page reads: " ++ format ++ " " ++ String.fromInt version)
            )


archiveV1Decoder : String -> String -> Decoder Archive
archiveV1Decoder base place =
    let
        stamped field decoder =
            Decode.map2 Tuple.pair (Decode.field field Decode.int) decoder
    in
    Decode.succeed
        (\from to stores plannedTrack points track visits posts weather sky suns radio comments ->
            case suns of
                sun :: _ ->
                    Decode.succeed
                        { from = from
                        , to = to
                        , stores = stores
                        , plannedTrack = plannedTrack
                        , points = Array.fromList points
                        , track = track
                        , walked = List.map walkedPieces track
                        , visits = visits
                        , posts = posts
                        , weather = weather
                        , sky = sky
                        , sun = sun
                        , suns = suns
                        , radio = radio
                        , comments = comments
                        }

                [] ->
                    Decode.fail "no sun times"
        )
        |> andMap (Decode.at [ "window", "from" ] Decode.int)
        |> andMap (Decode.at [ "window", "to" ] Decode.int)
        |> andMap (Decode.field "stores" (Decode.list storeDecoder))
        |> andMap (Decode.field "plannedTrack" (Decode.list latLonDecoder))
        |> andMap
            (Decode.field "points"
                (Decode.list
                    (Decode.map4 Position
                        (Decode.index 0 Decode.int)
                        (Decode.index 1 Decode.float)
                        (Decode.index 2 Decode.float)
                        (Decode.index 3 (Decode.nullable Decode.float))
                    )
                )
            )
        |> andMap
            (Decode.field "track"
                (Decode.list
                    (Decode.list
                        (Decode.map3 TrackPoint
                            (Decode.index 0 Decode.int)
                            (Decode.index 1 Decode.float)
                            (Decode.index 2 Decode.float)
                        )
                    )
                )
            )
        |> andMap (Decode.field "visits" (Decode.list visitDecoder))
        |> andMap (Decode.field "posts" (Decode.list (stamped "receivedAt" (Decode.map (rebasePost base) postDecoder))))
        |> andMap (Decode.field "weather" (Decode.list (stamped "fetchedAt" (weatherAtDecoder place))))
        |> andMap (Decode.field "sky" (Decode.list (stamped "at" (Decode.field "squares" (Decode.list skySquareDecoder)))))
        |> andMap (Decode.field "sun" (Decode.keyValuePairs sunDecoder |> Decode.map (List.map Tuple.second)))
        |> andMap (Decode.at [ "radio", "slots" ] (Decode.list Radio.slotDecoder))
        |> andMap
            (Decode.at [ "guests", "comments" ]
                (Decode.list
                    (Decode.map5 ArchivedComment
                        (Decode.field "postId" Decode.string)
                        (Decode.field "name" Decode.string)
                        (Decode.field "link" (Decode.nullable Decode.string))
                        (Decode.field "text" Decode.string)
                        (Decode.field "ts" Decode.int)
                    )
                )
            )
        |> Decode.andThen identity


skySquareDecoder : Decoder SkySquare
skySquareDecoder =
    Decode.map2 SkySquare
        (Decode.field "label" Decode.string)
        (Decode.field "color" Decode.string)


{-| The archive's media paths ("media/…"), from the JSON's own folder.
-}
rebasePost : String -> Post -> Post
rebasePost base post =
    let
        rebase url =
            if String.startsWith "media/" url then
                base ++ url

            else
                url

        clip c =
            { url = rebase c.url, posterUrl = Maybe.map rebase c.posterUrl }
    in
    { post
        | content =
            case post.content of
                Text text ->
                    Text text

                Photo full thumb ->
                    Photo (rebase full) (Maybe.map rebase thumb)

                Video url poster ->
                    Video (rebase url) (Maybe.map rebase poster)

                Voice url ->
                    Voice (rebase url)

                Pair pair ->
                    Pair { cut = clip pair.cut, first = clip pair.first, second = clip pair.second }
    }


{-| A stretch of the path walked, snapped to the streets once, a piece
per point, so it can be cut at any moment cheaply (see walkedAt).
-}
walkedPieces : List TrackPoint -> List WalkedPiece
walkedPieces stretch =
    let
        points =
            List.map mapPoint stretch
    in
    List.map3 WalkedPiece (List.map .ts stretch) points (SnapToStreets.pieces streets points)


mapPoint : { a | lat : Float, lon : Float } -> ( Float, Float )
mapPoint { lat, lon } =
    Projection.toMap { lat = lat, lon = lon }


{-| Show the replay at a moment (kept within the event): what /live would
have answered then, and the path walked by then.
-}
showAt : Int -> ReplayState -> Model -> Model
showAt requested replay model =
    let
        at =
            clamp replay.archive.from replay.archive.to requested

        response =
            snapshot at replay.archive
    in
    { model
        | replay = Replaying { replay | at = at }
        , latest = Just { response = response, receivedAt = Time.millisToPosix at }
        , failing = False
        , walked = walkedAt at response.position replay.archive
    }


{-| Synthetic clicks while playing: a post's box opens when the post
arrives and closes a little later: on the map, its pin's; on the
timeline, its moment's (McDonald's don't: too busy). "A little later" is
in the viewer's time (autoClickLead, autoClickLag), so it's the same at
any speed. Not at the fastest speed, where it'd be a blur. Only what
playback opened is closed by it; a click of the viewer's own stays until
playback opens something else. The last post (the finish) stays open
once it has opened, to the end and after.
-}
autoClick : Model -> Model
autoClick model =
    case ( model.replay, Maybe.map .response model.latest ) of
        ( Replaying r, Just response ) ->
            let
                where_ =
                    autoClickable model.route response r

                target =
                    if r.playing && r.speed < autoClickMaxSpeed then
                        autoTarget r where_

                    else
                        Nothing
            in
            if target == r.autoFocus then
                model

            else
                { model
                    | replay = Replaying { r | autoFocus = target }
                    , focused =
                        case target of
                            Just _ ->
                                target

                            Nothing ->
                                if model.focused == r.autoFocus && r.autoFocus /= lastPostFocus r where_ then
                                    Nothing

                                else
                                    model.focused
                }

        _ ->
            model


{-| Together, how long a post's box stays open after it arrives: ms of
the viewer's time. A post that another replaces within autoClickMin
isn't opened at all, so posts arriving together (photos sent at once
after a signal gap) don't flash by.
-}
autoClickLead : Int
autoClickLead =
    800


autoClickLag : Int
autoClickLag =
    1500


autoClickMin : Int
autoClickMin =
    500


{-| At this speed or faster, no synthetic clicks.
-}
autoClickMaxSpeed : Int
autoClickMaxSpeed =
    3600


{-| The posts playback can open on this view, oldest first with when each
arrived, and the box each opens in now. On the timeline: every post made
on the walk's day, in its moment (postMoments; one from another day
would be drawn at its time of day on the walk's, out of place). Elsewhere
(the map): every post with a place, on its pin (postSpots).
-}
type alias AutoClickable =
    { posts : List ( Int, Post )
    , boxOf : Post -> Maybe Focused
    }


autoClickable : Route -> LiveResponse -> ReplayState -> AutoClickable
autoClickable route response r =
    let
        containing post groups =
            List.filter (List.any (\p -> p.id == post.id)) groups |> List.head
    in
    if route == TimelineTab then
        let
            onDay =
                onWalkDay response.stores

            moments =
                postMoments onDay response.posts
        in
        { posts = List.filter (\( _, post ) -> onDay post.ts == post.ts) r.archive.posts
        , boxOf = \post -> containing post moments |> Maybe.map (momentId >> FocusedMoment)
        }

    else
        let
            spots =
                postSpots response.posts |> List.map .posts
        in
        { posts = List.filter (\( _, post ) -> post.at /= Nothing) r.archive.posts
        , boxOf = \post -> containing post spots |> Maybe.map (\posts -> FocusedPosts (spotId { at = ( 0, 0 ), posts = posts }))
        }


{-| What should be open now: of the posts whose moment is on, the one
that arrived last.
-}
autoTarget : ReplayState -> AutoClickable -> Maybe Focused
autoTarget r { posts, boxOf } =
    let
        lead =
            autoClickLead * r.speed

        lag =
            autoClickLag * r.speed

        -- Another post arrives too soon after this one.
        overtaken received =
            List.any (\( other, _ ) -> other > received && other - received <= autoClickMin * r.speed) posts

        lastReceived =
            List.map Tuple.first posts |> List.maximum
    in
    posts
        |> List.filter (\( received, _ ) -> not (overtaken received))
        |> List.filterMap
            (\( received, post ) ->
                boxOf post
                    |> Maybe.map
                        (\box ->
                            ( received
                            , if Just received == lastReceived then
                                r.archive.to

                              else
                                received + lead + lag
                            , box
                            )
                        )
            )
        |> List.filter (\( from, to, _ ) -> from <= r.at && r.at <= to)
        |> List.sortBy (\( from, _, _ ) -> -from)
        |> List.head
        |> Maybe.map (\( _, _, box ) -> box)


{-| The last post's box, once it's arrived.
-}
lastPostFocus : ReplayState -> AutoClickable -> Maybe Focused
lastPostFocus r { posts, boxOf } =
    case List.reverse posts of
        ( received, last ) :: _ ->
            if received <= r.at then
                boxOf last

            else
                Nothing

        [] ->
            Nothing


{-| Stop the replay playing (when the viewer takes the timeline over).
Unlike the scrubber's slider, it doesn't start again on its own.
-}
stopReplay : Model -> Model
stopReplay =
    withReplay (\r m -> { m | replay = Replaying { r | playing = False, scrubbing = False, scrubToward = Nothing } })


withReplay : (ReplayState -> Model -> Model) -> Model -> Model
withReplay f model =
    case model.replay of
        Replaying replay ->
            f replay model

        _ ->
            model


{-| What /live answered at `at` (recorder/api/src/live.ts), from the
archive: the latest of each thing by then.
-}
snapshot : Int -> Archive -> LiveResponse
snapshot at archive =
    let
        position =
            positionAt at archive.points
    in
    { serverTs = at
    , position = position
    , attempt = Nothing
    , stores = archive.stores
    , plannedTrack = archive.plannedTrack
    , track = List.filterMap (trackAt at position) archive.track
    , visits = List.filter (\v -> v.tapTs <= at) archive.visits
    , posts =
        archive.posts
            |> List.filter (\( received, _ ) -> received <= at)
            |> List.map Tuple.second
            |> List.reverse
    , weather = latestBy at archive.weather
    , sun =
        -- Today's: the one whose noon is nearest.
        List.foldl
            (\sun best ->
                if abs (sun.solarNoon - at) < abs (best.solarNoon - at) then
                    sun

                else
                    best
            )
            archive.sun
            archive.suns
    , sky = latestBy at archive.sky |> Maybe.withDefault []
    , radio = onAirAt at archive.radio
    }


{-| The last of a time-ordered list at or before `at`.
-}
latestBy : Int -> List ( Int, a ) -> Maybe a
latestBy at =
    List.foldl
        (\( ts, x ) found ->
            if ts <= at then
                Just x

            else
                found
        )
        Nothing


{-| The last fix at or before `at`, by halving.
-}
positionAt : Int -> Array Position -> Maybe Position
positionAt at points =
    let
        -- How many fixes are at or before `at`: the answer's in lo..hi.
        count lo hi =
            if lo >= hi then
                lo

            else
                let
                    mid =
                        (lo + hi) // 2
                in
                case Array.get mid points of
                    Just p ->
                        if p.ts <= at then
                            count (mid + 1) hi

                        else
                            count lo mid

                    Nothing ->
                        lo
    in
    Array.get (count 0 (Array.length points) - 1) points


{-| Whether the server's track would have had this fix
(recorder/export/track.ts, MAX_ACCURACY_M).
-}
onTrack : Position -> Bool
onTrack position =
    Maybe.withDefault 0 position.accuracy <= 50


{-| A stretch of the path walked as the server sent it at `at`: its points
up to then, and, if it was still going, on to the position then (the
simplified path's points can be minutes apart). Nothing before it began.
-}
trackAt : Int -> Maybe Position -> List TrackPoint -> Maybe (List ( Float, Float ))
trackAt at position stretch =
    let
        kept =
            List.filter (\p -> p.ts <= at) stretch

        toHere =
            case ( position, List.reverse kept ) of
                ( Just here, last :: _ ) ->
                    if List.length kept < List.length stretch && here.ts > last.ts && onTrack here then
                        [ ( here.lat, here.lon ) ]

                    else
                        []

                _ ->
                    []

        points =
            List.map (\p -> ( p.lat, p.lon )) kept ++ toHere
    in
    if List.length points >= 2 then
        Just points

    else
        Nothing


{-| The path walked by `at`, along the streets, as `walked` is for /live:
the pieces up to then, and the way on to the position then.
-}
walkedAt : Int -> Maybe Position -> Archive -> List (List ( Float, Float ))
walkedAt at position archive =
    List.filterMap
        (\stretch ->
            let
                kept =
                    List.filter (\p -> p.ts <= at) stretch

                toHere =
                    case ( position, List.reverse kept ) of
                        ( Just here, last :: _ ) ->
                            if List.length kept < List.length stretch && here.ts > last.ts && onTrack here then
                                SnapToStreets.pieces streets [ last.point, mapPoint here ] |> List.drop 1

                            else
                                []

                        _ ->
                            []
            in
            if List.length kept + List.length toHere >= 2 then
                Just (SnapToStreets.join (List.map .piece kept ++ toHere))

            else
                Nothing
        )
        archive.walked


{-| What the radio was playing at `at`, and what came next.
-}
onAirAt : Int -> List Radio.NowPlaying -> Maybe Radio.OnAir
onAirAt at slots =
    let
        isOnAt slot =
            Maybe.withDefault at slot.from <= at && at < Maybe.withDefault (at + 1) slot.to

        find rest =
            case rest of
                slot :: after ->
                    if isOnAt slot then
                        Just (Radio.OnAir slot (List.head after))

                    else
                        find after

                [] ->
                    Nothing
    in
    find slots


{-| Space plays or stops the replay, unless it's typing in a field or
pressing a focused button (which Space does itself). live.html keeps it
from scrolling the page too.
-}
spaceBar : msg -> Decoder msg
spaceBar msg =
    Decode.map5
        (\key repeat tag inputType editable ->
            key
                == " "
                && not repeat
                && not editable
                && not (List.member tag [ "TEXTAREA", "SELECT", "BUTTON" ])
                -- A field, but not the scrubber's slider, which Space does nothing to.
                && not (tag == "INPUT" && inputType /= "range")
        )
        (Decode.field "key" Decode.string)
        (Decode.oneOf [ Decode.field "repeat" Decode.bool, Decode.succeed False ])
        (Decode.oneOf [ Decode.at [ "target", "tagName" ] Decode.string, Decode.succeed "" ])
        (Decode.oneOf [ Decode.at [ "target", "type" ] Decode.string, Decode.succeed "" ])
        (Decode.oneOf [ Decode.at [ "target", "isContentEditable" ] Decode.bool, Decode.succeed False ])
        |> Decode.andThen
            (\yes ->
                if yes then
                    Decode.succeed msg

                else
                    Decode.fail "not the space bar"
            )


replayProblem : Http.Error -> String
replayProblem error =
    case error of
        Http.BadStatus code ->
            "the server answered " ++ String.fromInt code

        Http.BadBody message ->
            "it isn’t an archive this page can read: " ++ message

        Http.Timeout ->
            "it took too long"

        Http.NetworkError ->
            "no connection"

        Http.BadUrl url ->
            "bad address " ++ url


{-| The scrubber, over the page: play or stop, the moment shown, a slider
across the whole event, and the speed. Its own look (live.html, .replay),
not the site's: it belongs to the archive, not to /live.
-}
viewScrubber : String -> Replay -> Html Msg
viewScrubber archived replay =
    Html.div [ Attr.class "replay", Attr.attribute "role" "region", Attr.attribute "aria-label" "Replay" ]
        (Html.p [ Attr.class "replay-archived" ] [ Html.text archived ]
            :: (case replay of
            Replaying r ->
                let
                    nextSpeed =
                        case List.filter (\( speed, _ ) -> speed > r.speed) speeds of
                            ( speed, _ ) :: _ ->
                                speed

                            [] ->
                                List.head speeds |> Maybe.map Tuple.first |> Maybe.withDefault defaultSpeed

                    speedLabel =
                        List.filter (\( speed, _ ) -> speed == r.speed) speeds
                            |> List.head
                            |> Maybe.map Tuple.second
                            |> Maybe.withDefault (String.fromInt r.speed ++ "×")
                in
                [ Html.button
                    [ Attr.class "replay-play"
                    , Attr.type_ "button"
                    , Events.onClick (ReplayPlay (not r.playing))
                    , Attr.attribute "aria-label"
                        (if r.playing then
                            "Stop the replay"

                         else
                            "Play the replay"
                        )
                    ]
                    [ Icon.view
                        (if r.playing then
                            Icon.Stop

                         else
                            Icon.Play
                        )
                    ]
                , Html.span [ Attr.class "replay-when", Attr.attribute "aria-live" "off" ] [ Html.text (NewYorkTime.formatShort r.at) ]
                , Html.input
                    [ Attr.type_ "range"
                    , Attr.class "replay-slider"
                    , Attr.min (String.fromInt r.archive.from)
                    , Attr.max (String.fromInt r.archive.to)
                    , Attr.step "60000"
                    , Attr.value (String.fromInt r.at)
                    , Attr.attribute "aria-label" "Moment shown"
                    , Attr.attribute "aria-valuetext" (NewYorkTime.format r.at)
                    , Events.onInput (String.toFloat >> Maybe.map round >> Maybe.withDefault r.at >> ScrubTo)

                    -- "change": let go (or a key's step done).
                    , Events.on "change" (Decode.succeed ScrubEnd)
                    ]
                    []
                , Html.button
                    [ Attr.class "replay-speed"
                    , Attr.type_ "button"
                    , Events.onClick (ReplaySpeed nextSpeed)
                    , Attr.attribute "aria-label" ("Replay speed: " ++ speedLabel)
                    ]
                    [ Html.text speedLabel ]
                ]

            ReplayLoading _ ->
                [ Html.span [ Attr.class "replay-when" ] [ Html.text "Loading the archive…" ] ]

            ReplayFailed _ problem ->
                [ Html.span [ Attr.class "replay-when" ] [ Html.text ("Can’t load the archive: " ++ problem ++ ".") ] ]

            NotReplay ->
                []
               )
        )


{-| Under a post in the replay: the guests' comments made by then, as
/live showed them, with nothing to like or add.
-}
viewArchivedComments : ReplayState -> String -> Html Msg
viewArchivedComments replay postId =
    case List.filter (\c -> c.postId == postId && c.ts <= replay.at) replay.archive.comments of
        [] ->
            Html.text ""

        comments ->
            Html.div [ Attr.class "guest guest-archived" ]
                [ Html.ul [ Attr.class "guest-comments" ]
                    (List.map
                        (\c ->
                            Html.li [ Attr.class "guest-comment" ]
                                [ Html.strong []
                                    [ case c.link of
                                        Just href ->
                                            Html.a [ Attr.href href, Attr.rel "nofollow ugc noopener", Attr.target "_blank" ] [ Html.text c.name ]

                                        Nothing ->
                                            Html.text c.name
                                    ]
                                , Html.text " "
                                , Html.span [ Attr.class "guest-comment-text" ] [ Html.text c.text ]
                                ]
                        )
                        comments
                    )
                ]
