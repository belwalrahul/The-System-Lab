from rest_framework.decorators import api_view
from rest_framework.generics import RetrieveAPIView
from rest_framework.response import Response

from catalog.models import Product
from catalog.serializers import ProductSerializer
from catalog.services import list_products


@api_view(["GET"])
def product_list(request):
    return Response(ProductSerializer(list_products(), many=True).data)


class ProductDetail(RetrieveAPIView):
    queryset = Product.objects.select_related("category")
    serializer_class = ProductSerializer
