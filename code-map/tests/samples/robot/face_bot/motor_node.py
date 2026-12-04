"""Drive the motors over UART, with a watchdog."""
import serial
from rclpy.node import Node


class MotorNode(Node):
    def __init__(self):
        super().__init__('motor_node')
        self.port = serial.Serial('/dev/ttyUSB0', 115200)
        self.create_subscription(Twist, '/cmd_vel', self.on_cmd, 10)
        self.create_timer(0.1, self.watchdog)

    def on_cmd(self, cmd):
        self.port.write(cmd)

    def watchdog(self):
        self.port.write(b"0")
