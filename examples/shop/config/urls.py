from django.urls import include, path

urlpatterns = [
    path("api/", include("catalog.urls")),
    path("api/", include("orders.urls")),
    path("api/payments/", include("payments.urls")),
]
