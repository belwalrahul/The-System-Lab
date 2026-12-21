import asyncio
import time

from django.http import JsonResponse
from rest_framework.permissions import IsAdminUser
from rest_framework.response import Response
from rest_framework.views import APIView

from payments.models import Payment
from payments.services import refund_payment


class RefundView(APIView):
    permission_classes = [IsAdminUser]

    def post(self, request, pk):
        refund_payment(Payment.objects.get(pk=pk))
        return Response(status=204)


async def gateway_status(request):
    """Polled by the dashboard while a payment settles."""
    time.sleep(0.05)
    await asyncio.sleep(0)
    return JsonResponse({"status": "ok"})
