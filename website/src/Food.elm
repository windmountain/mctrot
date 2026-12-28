module Food exposing (Item, Nutrients, caloriesText, decoder, grouped, total, unknown)

{-| What was eaten at a McDonald's, from its receipts, with the nutrition
the recorder found for it (recorder/api/src/receipts/nutrition.ts).
-}

import Json.Decode as Decode exposing (Decoder)


{-| nutrition: for all of qty; Nothing when it isn't known.
-}
type alias Item =
    { name : String
    , qty : Int
    , nutrition : Maybe Nutrients
    }


type alias Nutrients =
    { calories : Float
    , carbsG : Float
    , fatG : Float
    , proteinG : Float
    , sodiumMg : Float
    }


decoder : Decoder (List Item)
decoder =
    Decode.list
        (Decode.map3 Item
            (Decode.field "name" Decode.string)
            (Decode.field "qty" Decode.int)
            (Decode.field "nutrition"
                (Decode.nullable
                    (Decode.map5 Nutrients
                        (Decode.field "calories" Decode.float)
                        (Decode.field "carbsG" Decode.float)
                        (Decode.field "fatG" Decode.float)
                        (Decode.field "proteinG" Decode.float)
                        (Decode.field "sodiumMg" Decode.float)
                    )
                )
            )
        )


{-| Of the items whose nutrition is known.
-}
total : List Item -> Nutrients
total items =
    let
        known =
            List.filterMap .nutrition items

        sum field =
            List.sum (List.map field known)
    in
    Nutrients (sum .calories) (sum .carbsG) (sum .fatG) (sum .proteinG) (sum .sodiumMg)


{-| How many items' nutrition isn't known.
-}
unknown : List Item -> Int
unknown items =
    List.length (List.filter (\item -> item.nutrition == Nothing) items)


{-| "1,245 cal"; "1,245+ cal" when there was more that isn't known; "? cal"
when none of it is.
-}
caloriesText : List Item -> String
caloriesText items =
    if unknown items == 0 then
        grouped (total items).calories ++ " cal"

    else if unknown items == List.length items then
        "? cal"

    else
        grouped (total items).calories ++ "+ cal"


{-| A whole number with commas: 12,345.
-}
grouped : Float -> String
grouped n =
    let
        go digits =
            if String.length digits <= 3 then
                digits

            else
                go (String.dropRight 3 digits) ++ "," ++ String.right 3 digits
    in
    go (String.fromInt (round n))
