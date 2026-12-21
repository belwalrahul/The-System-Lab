from django.urls import path

from catalog import views

urlpatterns = [
    path("products/", views.product_list, name="product-list"),
    path("products/<int:pk>/", views.ProductDetail.as_view(), name="product-detail"),
]
