module Walk exposing (url)

{-| A route as a link to the 3D walk (walk3d/, on the site at /walk/):

    /walk/?date=2027-01-02&stop=4&stops=4825-285,3364-300,24739-310-330

Unlike `Link`, which has a search's settings, this has what it found, so
the walk opens without searching and stays the same if the search or the
hours change. walk3d/route.js reads it.

-}

import Calendar


{-| `stops` has each McDonald's national store number, when the trotter gets
there, and when it leaves, in minutes after midnight beginning `date`. The
last is left out if it's just `stopMinutes` later (no waiting for the doors
to open).
-}
url : Calendar.Date -> Int -> List { a | mcdId : Int, arrival : Int, departure : Int } -> String
url date stopMinutes stops =
    let
        toText { mcdId, arrival, departure } =
            String.join "-"
                (List.map String.fromInt
                    (mcdId
                        :: arrival
                        :: (if departure == arrival + stopMinutes then
                                []

                            else
                                [ departure ]
                           )
                    )
                )
    in
    "/walk/?date="
        ++ Calendar.formatIso date
        ++ "&stop="
        ++ String.fromInt stopMinutes
        ++ "&stops="
        ++ String.join "," (List.map toText stops)
