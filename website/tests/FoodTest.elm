module FoodTest exposing (suite)

import Expect
import Food
import Json.Decode as Decode
import Test exposing (Test, describe, test)


{-| As /live sends it (recorder/api/live.schema.json).
-}
json : String
json =
    """[{"name":"Apple Slices","qty":2,"nutrition":{"calories":30,"carbsG":8,"fatG":0.5,"proteinG":0,"sodiumMg":10}},{"name":"Grimace Shake","qty":1,"nutrition":null}]"""


known : Float -> Food.Item
known calories =
    { name = "Thing", qty = 1, nutrition = Just (Food.Nutrients calories 1 2 3 4) }


shake : Food.Item
shake =
    { name = "Grimace Shake", qty = 1, nutrition = Nothing }


suite : Test
suite =
    describe "Food"
        [ test "reads what the recorder sends" <|
            \_ ->
                Decode.decodeString Food.decoder json
                    |> Expect.equal (Ok [ Food.Item "Apple Slices" 2 (Just { calories = 30, carbsG = 8, fatG = 0.5, proteinG = 0, sodiumMg = 10 }), shake ])
        , test "adds up what's known" <|
            \_ ->
                Food.total [ known 1000, shake, known 245 ]
                    |> Expect.equal { calories = 1245, carbsG = 2, fatG = 4, proteinG = 6, sodiumMg = 8 }
        , test "says when something isn't known" <|
            \_ ->
                List.map Food.caloriesText [ [ known 1245 ], [ known 30, shake ], [ shake ] ]
                    |> Expect.equal [ "1,245 cal", "30+ cal", "? cal" ]
        , test "commas" <|
            \_ -> List.map Food.grouped [ 0, 999, 1000, 12345, 1234567 ] |> Expect.equal [ "0", "999", "1,000", "12,345", "1,234,567" ]
        ]
