module WalkTest exposing (suite)

import Expect
import Test exposing (Test, describe, test)
import Walk


suite : Test
suite =
    describe "Walk.url"
        [ test "has each stop and when, and when it leaves only after a wait" <|
            \_ ->
                Walk.url ( 2027, 1, 2 )
                    4
                    [ { mcdId = 4825, arrival = 285, departure = 289 }
                    , { mcdId = 3364, arrival = 300, departure = 304 }
                    , { mcdId = 24739, arrival = 1450, departure = 1470 }
                    ]
                    -- walk3d/route.test.mjs reads links like this one
                    |> Expect.equal "/walk/?date=2027-01-02&stop=4&stops=4825-285,3364-300,24739-1450-1470"
        ]
