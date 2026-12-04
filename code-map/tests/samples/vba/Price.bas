Attribute VB_Name = "Price"
Option Explicit

Private Function round_price(x As Double) As Double
    round_price = Int(x * 100) / 100
End Function

' Sum of item prices.
Public Function total(items As Collection) As Double
    Dim s As Double, v As Variant
    For Each v In items: s = s + v: Next v
    total = round_price(s)
End Function
