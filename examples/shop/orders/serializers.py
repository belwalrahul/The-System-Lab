from rest_framework import serializers

from orders.models import Order, OrderItem


class OrderItemSerializer(serializers.ModelSerializer):
    class Meta:
        model = OrderItem
        fields = ["product", "quantity", "unit_price"]


class OrderSerializer(serializers.ModelSerializer):
    customer_name = serializers.CharField(source="customer.name", read_only=True)
    items = OrderItemSerializer(many=True, read_only=True)

    class Meta:
        model = Order
        fields = ["id", "customer_name", "status", "created_at", "items"]


class PlaceOrderSerializer(serializers.Serializer):
    customer = serializers.IntegerField()
    product = serializers.IntegerField()
    quantity = serializers.IntegerField(min_value=1, max_value=20)
