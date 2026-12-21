from django.urls import path

from payments.views import RefundView, gateway_status

urlpatterns = [
    path("status/", gateway_status),
    path("<int:pk>/refund/", RefundView.as_view()),
]
