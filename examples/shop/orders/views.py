from rest_framework import mixins, status, viewsets
from rest_framework.decorators import action
from rest_framework.response import Response

from orders import services
from orders.models import Order
from orders.serializers import OrderSerializer, PlaceOrderSerializer


class OrderViewSet(mixins.ListModelMixin, mixins.RetrieveModelMixin, viewsets.GenericViewSet):
    serializer_class = OrderSerializer

    def get_queryset(self):
        return Order.objects.order_by("-created_at")[:50] if self.action == "list" else Order.objects.all()

    def create(self, request):
        form = PlaceOrderSerializer(data=request.data)
        form.is_valid(raise_exception=True)
        order = services.place_order(
            form.validated_data["customer"], form.validated_data["product"], form.validated_data["quantity"]
        )
        return Response(OrderSerializer(order).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["get"])
    def total(self, request, pk=None):
        return Response({"total": services.order_total(self.get_object())})
