VERSION 1.0 CLASS
Attribute VB_Name = "Cart"
Option Explicit
Private items As Collection

Private Sub Class_Initialize()
    Set items = New Collection
End Sub

Public Function add(p As Double) As Double
    items.add p
    add = Me.sum()
End Function

Public Function sum() As Double
    sum = Price.total(items)
End Function
